import { ExecutionContext, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CustomerSessionGuard, NOT_AUTHENTICATED_MESSAGE } from '../../auth/customer-session.guard';
import { BaasService } from '../../services/baas.service';

/**
 * Guard contract pinned by this PR:
 *   - @Public() routes always pass.
 *   - Open mode (BaasService.isOpenMode(): NO credential configured): guard
 *     short-circuits, no bearer required.
 *   - Cluster mode (isRegistered() === true): bearer required, validated
 *     against the host's customer-session bridge, bound to this app's appId,
 *     and stamped as `request.customer` + `request.customerToken`.
 *   - Credentials configured but not authenticated (neither of the above):
 *     503 for everyone — never the open sandbox.
 */
function makeContext(
  authHeader?: string,
  handler: () => void = () => undefined,
): ExecutionContext {
  const request = {
    headers: authHeader ? { authorization: authHeader } : {},
  };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => class FakeController {},
  } as unknown as ExecutionContext;
}

describe('CustomerSessionGuard', () => {
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
  });

  describe('@Public() routes', () => {
    it('lets through @Public() routes even in cluster mode', async () => {
      const baas = {
        isOpenMode: () => false,
        isRegistered: () => true,
        getBaasClient: () => ({ customerSession: { validate: jest.fn() } }),
        getHostUrl: () => 'https://host.example',
      } as unknown as BaasService;
      const guard = new CustomerSessionGuard(reflector, baas);
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      const ok = await guard.canActivate(makeContext());
      expect(ok).toBe(true);
    });
  });

  describe('in-memory / open mode', () => {
    it('returns 200 (true) without any bearer when not registered', async () => {
      const baas = {
        isOpenMode: () => true,
        isRegistered: () => false,
        getBaasClient: () => null,
        getHostUrl: () => null,
      } as unknown as BaasService;
      const guard = new CustomerSessionGuard(reflector, baas);
      const ok = await guard.canActivate(makeContext());
      expect(ok).toBe(true);
    });

    it('does not require bearer regardless of header presence', async () => {
      const baas = {
        isOpenMode: () => true,
        isRegistered: () => false,
        getBaasClient: () => null,
        getHostUrl: () => null,
      } as unknown as BaasService;
      const guard = new CustomerSessionGuard(reflector, baas);
      const ok = await guard.canActivate(makeContext('Bearer whatever'));
      expect(ok).toBe(true);
    });

    it('onModuleInit logs the open-mode WARN (deferred via microtask)', async () => {
      const baas = {
        isOpenMode: () => true,
        isRegistered: () => false,
        getBaasClient: () => null,
        getHostUrl: () => null,
      } as unknown as BaasService;
      const guard = new CustomerSessionGuard(reflector, baas);
      // Spy on the guard's logger
      const warnSpy = jest.spyOn((guard as unknown as { logger: { warn: jest.Mock } }).logger, 'warn');
      guard.onModuleInit();
      // Microtask flush
      await Promise.resolve();
      expect(warnSpy).toHaveBeenCalled();
      expect(warnSpy.mock.calls[0][0]).toMatch(/OPEN MODE/);
    });
  });

  // Security: a credentialed app whose boot auth failed
  // (or that holds only VALIDATOR_API_KEY) used to be "open mode" — every route
  // unauthenticated, the app's key and one shared in-memory namespace served
  // to anyone. Open mode is now decided by configuration.
  describe('credentials configured, not authenticated', () => {
    function unauthenticatedBaas(validate = jest.fn()) {
      return {
        isOpenMode: () => false,
        isRegistered: () => false,
        getBaasClient: () => ({ customerSession: { validate } }),
        getHostUrl: () => 'https://host.example',
        getAppId: () => null,
      } as unknown as BaasService;
    }

    it.each([
      ['no bearer', undefined],
      ['a bearer', 'Bearer some-jwt'],
    ])('503 with %s — the open-mode pass does not apply, nothing is validated or stamped', async (_l, header) => {
      const validate = jest.fn();
      const guard = new CustomerSessionGuard(reflector, unauthenticatedBaas(validate));
      const ctx = makeContext(header);
      const req = ctx.switchToHttp().getRequest() as { customer?: unknown; customerToken?: string };
      await expect(guard.canActivate(ctx)).rejects.toThrow(new ServiceUnavailableException(NOT_AUTHENTICATED_MESSAGE));
      expect(validate).not.toHaveBeenCalled();
      expect(req.customer).toBeUndefined();
      expect(req.customerToken).toBeUndefined();
    });

    it('@Public() routes still pass', async () => {
      const guard = new CustomerSessionGuard(reflector, unauthenticatedBaas());
      jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(true);
      await expect(guard.canActivate(makeContext())).resolves.toBe(true);
    });

    it('onModuleInit logs NOT AUTHENTICATED as an error, never the OPEN MODE warning', async () => {
      const guard = new CustomerSessionGuard(reflector, unauthenticatedBaas());
      const logger = (guard as unknown as { logger: { warn: jest.Mock; error: jest.Mock } }).logger;
      const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
      guard.onModuleInit();
      await Promise.resolve();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy.mock.calls[0][0]).toMatch(/NOT AUTHENTICATED/);
    });
  });

  describe('cluster mode', () => {
    const validatedSession = {
      sessionId: 's1',
      appId: 'app-1',
      customerChain: 'xrpl',
      customerAddress: 'rAlice',
      createdAt: '2026-05-01T00:00:00Z',
      expiresAt: '2026-05-01T00:15:00Z',
      lastActivityAt: '2026-05-01T00:00:00Z',
    };

    function clusterBaas(validateImpl: jest.Mock, appId: string | null = 'app-1') {
      return {
        isOpenMode: () => false,
        isRegistered: () => true,
        getBaasClient: () => ({ customerSession: { validate: validateImpl } }),
        getHostUrl: () => 'https://host.example',
        getAppId: () => appId,
      } as unknown as BaasService;
    }

    it('401 naming the app\'s own sign-in legs when no bearer present', async () => {
      const validate = jest.fn();
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate));
      let thrown: unknown;
      try {
        await guard.canActivate(makeContext());
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(UnauthorizedException);
      const msg = (thrown as UnauthorizedException).message;
      expect(msg).toMatch(/customer-session required/);
      // It points the caller at the SDK's browser-safe sign-in client, not at a
      // raw engines route, and not at the backend relay this app no longer has.
      expect(msg).toContain("CustomerSessionClient.login from '@hsuite/smart-engines-sdk/customer-session'");
      expect(msg).not.toContain('/api/customer-session');
      expect(msg).not.toMatch(/\/api\/v3\//);
      expect(validate).not.toHaveBeenCalled();
    });

    it('401 when bearer is invalid', async () => {
      const validate = jest.fn().mockRejectedValue(new Error('bad jwt'));
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate));
      await expect(guard.canActivate(makeContext('Bearer bogus'))).rejects.toBeInstanceOf(UnauthorizedException);
      expect(validate).toHaveBeenCalledWith('bogus');
    });

    it('200 + attaches request.customer when bearer valid', async () => {
      const validate = jest.fn().mockResolvedValue(validatedSession);
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate));
      const ctx = makeContext('Bearer good-jwt');
      const req = ctx.switchToHttp().getRequest() as { customer?: typeof validatedSession };
      const ok = await guard.canActivate(ctx);
      expect(ok).toBe(true);
      expect(req.customer).toEqual(validatedSession);
    });

    // Security: the SDK's SdkRequestContextInterceptor reads
    // `request.customerToken` to put this customer in the request context; an
    // unstamped token leaves every bare BaaS call running as the app.
    it('stamps request.customerToken with the validated bearer, verbatim', async () => {
      const validate = jest.fn().mockResolvedValue(validatedSession);
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate));
      const ctx = makeContext('Bearer good-jwt');
      const req = ctx.switchToHttp().getRequest() as { customerToken?: string };
      await guard.canActivate(ctx);
      expect(req.customerToken).toBe('good-jwt');
    });

    it('stamps nothing when the bearer is invalid', async () => {
      const validate = jest.fn().mockRejectedValue(new Error('bad jwt'));
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate));
      const ctx = makeContext('Bearer bogus');
      const req = ctx.switchToHttp().getRequest() as { customer?: unknown; customerToken?: string };
      await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(req.customer).toBeUndefined();
      expect(req.customerToken).toBeUndefined();
    });

    it('401 for a session minted for ANOTHER app — nothing stamped, so nothing is forwarded', async () => {
      const validate = jest.fn().mockResolvedValue({ ...validatedSession, appId: 'someone-elses-app' });
      const guard = new CustomerSessionGuard(reflector, clusterBaas(validate, 'app-1'));
      const ctx = makeContext('Bearer foreign-jwt');
      const req = ctx.switchToHttp().getRequest() as { customer?: unknown; customerToken?: string };
      await expect(guard.canActivate(ctx)).rejects.toThrow('minted for another app');
      expect(req.customer).toBeUndefined();
      expect(req.customerToken).toBeUndefined();
    });

    it('defensive: registered but client is null → 401', async () => {
      const baas = {
        isOpenMode: () => false,
        isRegistered: () => true,
        getBaasClient: () => null,
        getHostUrl: () => 'https://host.example',
      } as unknown as BaasService;
      const guard = new CustomerSessionGuard(reflector, baas);
      await expect(guard.canActivate(makeContext('Bearer x'))).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });
});
