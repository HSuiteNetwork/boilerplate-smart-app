import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from './public.decorator';
import { extractBearer } from '../common/extract-bearer';
import { BaasService } from '../services/baas.service';
import type { CustomerSessionInfo } from '@hsuite/smart-engines-sdk';

/**
 * Customer-session guard (TokenGate Face B).
 *
 * Replaces the old API-key auth with the real Smart Engines model: the
 * customer holds a wallet on chain X (XRPL, Hedera, Polkadot, …) and signs in
 * against the host with the SDK's `CustomerSessionClient.login`
 * (`@hsuite/smart-engines-sdk/customer-session`), receiving a short-lived,
 * opaque bearer for this app (never decode it). Subsequent customer→smart-app
 * calls carry that bearer in `Authorization: Bearer <token>`.
 *
 * Three states:
 *
 *   1. **Cluster mode** — `BaasService.isRegistered()` is true. The guard
 *      requires a bearer on every non-`@Public()` request and validates it
 *      against the host's customer-session bridge. Missing/invalid bearer →
 *      401; a missing one names `CustomerSessionClient.login`.
 *
 *   2. **Open mode** — `BaasService.isOpenMode()`: the app holds NO credential
 *      (no cluster credentials, no `VALIDATOR_API_KEY`), decided from
 *      configuration. Every BaaS plane is served by local in-memory stores
 *      (`BaasStoreService` / `FunctionsStoreService` / …), and nothing a caller
 *      does acts with an app authority, because there is none — the sandbox is
 *      single-tenant and ephemeral by construction. With nothing to guard and
 *      no host bridge to validate a bearer against, the guard lets every
 *      request through. This is the documented zero-cred fork-and-run mode (see
 *      this app's `README.md`); a one-time WARN is logged on boot.
 *
 *   3. **Credentials configured, not authenticated** — neither of the above
 *      (boot auth failed, e.g. the host was unreachable; or only
 *      `VALIDATOR_API_KEY` is set, with no cluster to verify a caller). No
 *      caller can be verified, and an unverified one must never act with the
 *      app's key or share one in-memory namespace with the app's real
 *      customers: every non-`@Public()` route is a 503 until the app
 *      authenticates (it retries in the background).
 *
 * In every state, routes decorated `@Public()` always pass.
 */
/** The 503 body while the app holds credentials but is not authenticated against the cluster. */
export const NOT_AUTHENTICATED_MESSAGE =
  'this smart-app is not authenticated against the cluster, so it cannot verify any caller: ' +
  'only public routes are served until it is — try again shortly';

@Injectable()
export class CustomerSessionGuard implements CanActivate, OnModuleInit {
  private readonly logger = new Logger(CustomerSessionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly baas: BaasService,
  ) {}

  onModuleInit(): void {
    // Defer the open-mode warning by a tick so it fires AFTER BaasService.onModuleInit
    // (Nest runs OnModuleInit hooks in dependency order, but services in the same
    // module are not guaranteed ordered — a microtask is enough since BaasService's
    // init is async; the log makes the in-memory mode loud either way).
    queueMicrotask(() => {
      if (this.baas.isOpenMode()) {
        this.logger.warn(
          'OPEN MODE: no credentials configured — /baas/* routes are served by LOCAL in-memory stores and ' +
            'require no auth. The app holds no cluster session and no VALIDATOR_API_KEY, so nothing a caller does ' +
            'acts with an app authority, and there is no engine state or other user data to protect. This is the ' +
            'documented zero-cred fork-and-run path. Run `hsuite init` + `hsuite subscribe` to enable cluster mode ' +
            '+ customer-session enforcement.',
        );
      } else if (!this.baas.isRegistered()) {
        this.logger.error(
          'NOT AUTHENTICATED: credentials are configured (cluster: SMART_HOST_URL + XRPL_SEED/XRPL_ADDRESS or ' +
            'APP_TOKEN; or VALIDATOR_API_KEY) but the app is not authenticated against a cluster, so no caller can ' +
            'be verified: every non-public route answers 503 until it is. With only VALIDATOR_API_KEY set, unset ' +
            'it for the zero-credential sandbox or configure the cluster.',
        );
      }
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    // Open mode (no credential configured): the local in-memory stores serve
    // the request and the app holds no authority to lend, so there is nothing
    // to protect. Decided from configuration — see class JSDoc.
    if (this.baas.isOpenMode()) return true;
    // Credentials configured but not authenticated: nothing can verify the
    // caller, so refuse rather than serve them as the open sandbox.
    if (!this.baas.isRegistered()) throw new ServiceUnavailableException(NOT_AUTHENTICATED_MESSAGE);

    const request = context
      .switchToHttp()
      .getRequest<Request & { customer?: CustomerSessionInfo; customerToken?: string }>();
    const bearer = extractBearer(request.headers.authorization);
    if (!bearer) {
      throw new UnauthorizedException(
        'customer-session required. Sign in against the host with CustomerSessionClient.login from ' +
          "'@hsuite/smart-engines-sdk/customer-session' (challenge → wallet signs → verify) → " +
          'attach Authorization: Bearer <token>',
      );
    }

    const client = this.baas.getBaasClient();
    if (!client) {
      // Defensive: isRegistered() was true above but the underlying client is
      // somehow null. Don't 500 — treat as unauth and tell the caller.
      this.logger.warn('BaaS registered but no client available — cannot validate bearer');
      throw new UnauthorizedException('smart-app is not authenticated against the host');
    }

    let session: CustomerSessionInfo;
    try {
      session = await client.customerSession.validate(bearer);
    } catch (err) {
      this.logger.debug(`customer-session validate failed: ${(err as Error).message}`);
      throw new UnauthorizedException('invalid or expired customer-session bearer');
    }
    // A session another app minted is not a customer of THIS app: forwarding it
    // would act for a stranger. Same check as the SDK's own CustomerSessionGuard.
    const ownAppId = this.baas.getAppId();
    if (ownAppId && session.appId !== ownAppId) {
      throw new UnauthorizedException('customer-session bearer was minted for another app');
    }
    request.customer = session;
    // The raw bearer, for the SDK's `SdkRequestContextInterceptor` (registered
    // globally in AppModule): it puts this customer in the request context, so
    // every BaaS call the handler makes on a customer-scoped plane is forwarded
    // for them, and a platform-paid write relayed for them is refused.
    // Services still pass it explicitly too.
    request.customerToken = bearer;
    return true;
  }

}
