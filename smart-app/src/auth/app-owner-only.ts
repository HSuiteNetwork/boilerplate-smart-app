import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { AppOwnerOnly as SdkAppOwnerOnly } from '@hsuite/smart-engines-sdk/nestjs';
import type { CustomerSessionInfo } from '@hsuite/smart-engines-sdk';
import { BaasService } from '../services/baas.service';
import { NOT_AUTHENTICATED_MESSAGE } from './customer-session.guard';

/** The 403 body for a caller that is not the app's owner. */
export const APP_OWNER_ONLY_MESSAGE =
  "app-owner only: this route acts with the app's own authority — sign in with the wallet that owns this app";

/**
 * Serves a route to the app's OWNER only: the wallet the smart-app itself
 * authenticates with (`XRPL_SEED`), which is the app's `developerWallet` on the
 * host — the one wallet whose session the host's `AppAuthorityGuard` accepts as
 * an app-owner principal.
 *
 * Cluster mode: the customer session the global `CustomerSessionGuard`
 * validated must be that wallet's (chain `xrpl`, same address); anyone else is
 * a 403 before the handler runs. No app signer configured (an `APP_TOKEN`
 * deployment without `XRPL_SEED`) refuses everyone — fail closed, never open.
 *
 * Open mode (`BaasService.isOpenMode()`: the app holds NO credential, decided
 * from configuration): passes, like every route there — there is no app
 * authority to protect. A validator-direct route then calls `VALIDATOR_URL`
 * with no API key, as the caller could themselves.
 *
 * Credentials configured but not authenticated (boot auth failed, or only
 * `VALIDATOR_API_KEY` is set): 503 for everyone. No owner can be verified, and
 * the route would otherwise spend the app's key for an anonymous caller. This
 * guard does not lean on `CustomerSessionGuard` having refused first.
 */
@Injectable()
export class AppOwnerOnlyGuard implements CanActivate {
  private readonly logger = new Logger(AppOwnerOnlyGuard.name);

  constructor(private readonly baas: BaasService) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.baas.isOpenMode()) return true;
    if (!this.baas.isRegistered()) throw new ServiceUnavailableException(NOT_AUTHENTICATED_MESSAGE);
    const session = context.switchToHttp().getRequest<{ customer?: CustomerSessionInfo }>().customer;
    if (!session) {
      throw new UnauthorizedException('app-owner route requires a customer-session for this app');
    }
    const owner = this.baas.getAppXrplAddress();
    if (!owner) {
      this.logger.error(
        'app-owner route refused: no app XRPL signer (XRPL_SEED) is configured, so the owner wallet is unknown',
      );
      throw new ForbiddenException(APP_OWNER_ONLY_MESSAGE);
    }
    if (session.customerChain !== 'xrpl' || session.customerAddress !== owner) {
      throw new ForbiddenException(APP_OWNER_ONLY_MESSAGE);
    }
    return true;
  }
}

/**
 * Mark a route as the app's own write, served to the app owner only.
 * Use it — never the SDK's bare `AppOwnerOnly()` — on a route
 * that acts with the app's own authority: work the platform pays for on the
 * app's behalf (`rules.publish`, the single-shot `entities.create*`), and any
 * call made with the app's own credential that names no customer (the
 * validator-direct token admin and transfer routes, on `VALIDATOR_API_KEY`). It
 * does two things that must go together.
 *
 *  1. {@link AppOwnerOnlyGuard} refuses everyone but the owner.
 *  2. The SDK's `AppOwnerOnly()` metadata tells `SdkRequestContextInterceptor`
 *     not to put the caller in the request context, so the route's calls go out
 *     as the APP — the platform-paid write the host admits for its app-owner
 *     session — instead of being refused by the SDK as an unsponsored write
 *     relayed for a customer.
 *
 * The SDK metadata alone would drop the customer context WITHOUT restricting
 * who may call: that is why this app never uses it on its own.
 */
export const AppOwnerOnly = () => applyDecorators(SdkAppOwnerOnly(), UseGuards(AppOwnerOnlyGuard));
