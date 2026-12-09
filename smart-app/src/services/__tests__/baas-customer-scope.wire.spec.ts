import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { BaasClient } from '@hsuite/smart-engines-sdk';
import { SdkRequestContextInterceptor } from '@hsuite/smart-engines-sdk/nestjs';
import { defer, from, lastValueFrom } from 'rxjs';
import { BaasService } from '../baas.service';
import { EntitiesService } from '../../modules/entities/entities.service';

/**
 * The customer reaches the host on the wire — through the REAL SDK
 * `BaasClient`, not a mock of it. Pins the contract the customer-scoping fix relies
 * on: `BaasService.forCustomer(token)` makes the SDK send the customer session
 * as `X-Customer-Session-Token` under the app's own bearer, which is what the
 * host scopes a db / storage / messaging call to. If an SDK upgrade stopped sending it, the security spec's fake host
 * would still pass; this would not.
 */
describe('BaasService → real SDK: the customer session is on every data-plane request', () => {
  let seen: Array<{ method: string; url: string; headers: Record<string, string> }>;
  let baas: BaasService;

  const respond = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

  beforeEach(() => {
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      const url = String(input);
      seen.push({ method: init?.method ?? 'GET', url, headers });
      if (url.includes('/functions/')) {
        if (url.endsWith('/logs')) return respond({ logs: [] });
        if (url.endsWith('/code')) return respond({ functionId: 'fn-1', code: 'x', codeHash: 'h' });
        return respond({ functionId: 'fn-1', name: 'x', status: 'active', functions: [] });
      }
      if (url.includes('/entities/')) return respond({ entityId: 'ent-1', entityType: 'token', chainAccounts: {} });
      if (url.includes('/storage')) return respond({ files: [], total: 0 });
      if (url.includes('/messaging')) return respond({ messages: [], total: 0, hasMore: false });
      if ((init?.method ?? 'GET') === 'GET' || url.includes('/find')) return respond({ documents: [], total: 0 });
      return respond({
        document: { _id: 'doc-1', data: {}, createdAt: 1, updatedAt: 1, version: 1 },
        stateTransition: {},
      });
    });
    baas = new BaasService(new ConfigService({}));
    const client = new BaasClient({
      hostUrl: 'http://host.test',
      appId: 'app-under-test',
      authToken: 'app-session-token',
      allowInsecure: true,
      pathPrefix: '',
    });
    (baas as unknown as { client: unknown }).client = client;
    (baas as unknown as { appId: string }).appId = 'app-under-test';
    // The SDK signs function code with a dynamic `import('crypto')`, which jest's
    // CommonJS VM refuses without --experimental-vm-modules. Stub ONLY the
    // signature (not the wire): deploy / eval still go out through the real client.
    jest
      .spyOn(Object.getPrototypeOf(client.functions), 'signCode')
      .mockImplementation(async (code: unknown) => ({ code, hash: 'h', timestamp: 't', signature: 's', publicKey: 'p' }));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('db insert / find, storage list and messaging history each carry X-Customer-Session-Token', async () => {
    await baas.dbInsert('notes', { secret: 'a' }, 'tok-A');
    await baas.dbFind('notes', 'tok-B');
    await baas.storageList('tok-A');
    await baas.messagingHistory('room', 10, 'tok-B');

    expect(seen).toHaveLength(4);
    expect(seen.map((r) => r.headers['x-customer-session-token'])).toEqual(['tok-A', 'tok-B', 'tok-A', 'tok-B']);
    // Under the APP's bearer: the host authenticates the app, then scopes to the customer.
    for (const r of seen) expect(r.headers['authorization']).toBe('Bearer app-session-token');
  });

  // No request context here: these pin the EXPLICIT forwarding on its own, so a
  // service that stopped passing the token fails here even though the app's
  // global SdkRequestContextInterceptor would paper over it on a live route.
  it('every functions call and the entity read carry X-Customer-Session-Token, under the app bearer', async () => {
    await baas.functionsDeploy({ name: 'x', code: 'y' }, 'tok-A');
    await baas.functionsList('tok-B');
    await baas.functionsGet('fn-1', 'tok-A');
    await baas.functionsGetCode('fn-1', 'tok-B');
    await baas.functionsLogs('fn-1', undefined, 'tok-A');
    await baas.functionsInvoke('fn-1', {}, 'tok-B');
    await baas.functionsEval({ code: 'y' }, 'tok-A');
    await baas.functionsDelete('fn-1', 'tok-B');
    await new EntitiesService(baas, '').findOne('ent-1', 'tok-A');

    expect(seen.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'POST /api/v3/baas/functions/app-under-test',
      'GET /api/v3/baas/functions/app-under-test',
      'GET /api/v3/baas/functions/app-under-test/fn-1',
      'GET /api/v3/baas/functions/app-under-test/fn-1/code',
      'GET /api/v3/baas/functions/app-under-test/fn-1/logs',
      'POST /api/v3/baas/functions/app-under-test/fn-1/invoke',
      'POST /api/v3/baas/functions/app-under-test/eval',
      'DELETE /api/v3/baas/functions/app-under-test/fn-1',
      'GET /api/v3/baas/entities/ent-1',
    ]);
    expect(seen.map((r) => r.headers['x-customer-session-token'])).toEqual([
      'tok-A', 'tok-B', 'tok-A', 'tok-B', 'tok-A', 'tok-B', 'tok-A', 'tok-B', 'tok-A',
    ]);
    for (const r of seen) expect(r.headers['authorization']).toBe('Bearer app-session-token');
  });

  /**
   * SDK 10 adds its own forwarding: inside a request its
   * `SdkRequestContextInterceptor` served to a customer, a bare app-client call
   * carries that customer. The app registers it globally (app.module.ts); these
   * run the SDK's real one around the explicit path, to pin that the two never
   * stack: `forCustomer`'s explicit token wins, is sent once, and no token is
   * still a 401 — never the ambient customer, never the app.
   */
  describe('with an SDK 10 served-customer context around the call', () => {
    const servedTo = <T>(customerToken: string, work: () => Promise<T>): Promise<T> => {
      const interceptor = new SdkRequestContextInterceptor(new Reflector());
      const context = {
        getType: () => 'http',
        switchToHttp: () => ({ getRequest: () => ({ customerToken }) }),
        getHandler: () => servedTo,
        getClass: () => Object,
      } as unknown as ExecutionContext;
      return lastValueFrom(interceptor.intercept(context, { handle: () => defer(() => from(work())) }));
    };

    it('the context is live: a bare app-client db call is sent as the served customer', async () => {
      const client = baas.getBaasClient()!;
      await servedTo('tok-AMBIENT', () => client.db.find('notes'));
      expect(seen).toHaveLength(1);
      expect(seen[0].headers['x-customer-session-token']).toBe('tok-AMBIENT');
    });

    it('forCustomer sends its own token exactly once; the served customer neither replaces nor joins it', async () => {
      await servedTo('tok-AMBIENT', async () => {
        await baas.dbInsert('notes', { secret: 'b' }, 'tok-B');
        await baas.dbFind('notes', 'tok-B');
        await baas.storageList('tok-B');
        await baas.messagingHistory('room', 10, 'tok-B');
        await baas.functionsList('tok-B');
        await baas.functionsDeploy({ name: 'x', code: 'y' }, 'tok-B');
        await new EntitiesService(baas, '').findOne('ent-1', 'tok-B');
      });
      expect(seen).toHaveLength(7);
      // Headers.forEach joins a repeated header with ", ": a second copy would show here.
      expect(seen.map((r) => r.headers['x-customer-session-token'])).toEqual(Array(7).fill('tok-B'));
      for (const r of seen) expect(r.headers['authorization']).toBe('Bearer app-session-token');
    });

    it('no customer token is a 401 before any request, even with a served customer in context', async () => {
      await expect(servedTo('tok-AMBIENT', () => baas.dbFind('notes', undefined))).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(
        servedTo('tok-AMBIENT', () => baas.dbInsert('notes', { secret: 'c' }, undefined)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(seen).toHaveLength(0);
    });
  });
});
