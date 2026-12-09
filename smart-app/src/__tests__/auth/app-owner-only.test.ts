import {
  Controller,
  ExecutionContext,
  ForbiddenException,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { IS_APP_OWNER_ONLY_KEY } from '@hsuite/smart-engines-sdk/nestjs';
import { APP_OWNER_ONLY_MESSAGE, AppOwnerOnly, AppOwnerOnlyGuard } from '../../auth/app-owner-only';
import { AccountsController } from '../../modules/accounts/accounts.controller';
import { TokensController } from '../../modules/tokens/tokens.controller';
import { TransfersController } from '../../modules/transfers/transfers.controller';
import { RulesController } from '../../modules/rules/rules.controller';
import { BaasService } from '../../services/baas.service';

/**
 * Security: a write the app makes with its own authority — a
 * platform-paid one (rule publish, single-shot account / token create) or a
 * validator-direct one on its own VALIDATOR_API_KEY (token admin, transfers) —
 * is served to the app's OWNER only — the XRPL_SEED wallet, the app's
 * developerWallet on the host — never to whichever customer calls it.
 */
const OWNER = 'rAppOwnerWalletXXXXXXXXXXXXXXXXXXX';

function ctx(customer?: { customerChain: string; customerAddress: string }): ExecutionContext {
  const request = customer ? { customer } : {};
  return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

/** `open`: no credential configured; `registered`: authenticated against the cluster. Never both. */
function baas(registered: boolean, owner: string | null = OWNER, open = false): BaasService {
  return {
    isOpenMode: () => open,
    isRegistered: () => registered,
    getAppXrplAddress: () => owner,
  } as unknown as BaasService;
}

describe('AppOwnerOnlyGuard', () => {
  it('cluster: the owner wallet passes', () => {
    expect(new AppOwnerOnlyGuard(baas(true)).canActivate(ctx({ customerChain: 'xrpl', customerAddress: OWNER }))).toBe(
      true,
    );
  });

  it('cluster: any other customer is a 403', () => {
    const guard = new AppOwnerOnlyGuard(baas(true));
    expect(() => guard.canActivate(ctx({ customerChain: 'xrpl', customerAddress: 'rSomeCustomer' }))).toThrow(
      new ForbiddenException(APP_OWNER_ONLY_MESSAGE),
    );
  });

  it("cluster: the owner's address on another chain is not the owner (403)", () => {
    const guard = new AppOwnerOnlyGuard(baas(true));
    expect(() => guard.canActivate(ctx({ customerChain: 'hedera', customerAddress: OWNER }))).toThrow(
      ForbiddenException,
    );
  });

  it('cluster: no validated session is a 401', () => {
    expect(() => new AppOwnerOnlyGuard(baas(true)).canActivate(ctx())).toThrow(UnauthorizedException);
  });

  it('cluster: an unknown owner (no XRPL_SEED signer) refuses everyone — fail closed', () => {
    const guard = new AppOwnerOnlyGuard(baas(true, null));
    expect(() => guard.canActivate(ctx({ customerChain: 'xrpl', customerAddress: OWNER }))).toThrow(
      ForbiddenException,
    );
  });

  it('open mode (no credential configured) passes, like every route there — there is no app authority', () => {
    expect(new AppOwnerOnlyGuard(baas(false, null, true)).canActivate(ctx())).toBe(true);
  });

  // A credentialed app whose boot auth failed (or that holds only
  // VALIDATOR_API_KEY) is not open mode: the route would spend the app's own
  // key for whoever calls it. Refused even if the session guard did not run.
  it.each([
    ['no session', undefined],
    ["the owner's session", { customerChain: 'xrpl', customerAddress: OWNER }],
  ])('credentials configured but not authenticated: 503 with %s', (_l, customer) => {
    const guard = new AppOwnerOnlyGuard(baas(false, OWNER, false));
    expect(() => guard.canActivate(ctx(customer))).toThrow(ServiceUnavailableException);
  });
});

describe('@AppOwnerOnly()', () => {
  it('sets the SDK metadata (no customer request context) AND the owner guard, together', () => {
    @Controller('probe')
    class Probe {
      @AppOwnerOnly()
      @Post()
      write(): void {}
    }
    const handler = Probe.prototype.write;
    expect(Reflect.getMetadata(IS_APP_OWNER_ONLY_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([AppOwnerOnlyGuard]);
  });

  it.each([
    ['POST /api/accounts', AccountsController.prototype.create],
    ['POST /api/tokens', TokensController.prototype.create],
    ['POST /rules/publish', RulesController.prototype.publish],
    // Validator-direct writes on the app's own VALIDATOR_API_KEY, naming no customer.
    ['POST /api/tokens/:chain/:tokenId/mint', TokensController.prototype.mint],
    ['POST /api/tokens/:chain/:tokenId/burn', TokensController.prototype.burn],
    ['POST /api/tokens/:chain/:tokenId/pause', TokensController.prototype.pause],
    ['POST /api/tokens/:chain/:tokenId/unpause', TokensController.prototype.unpause],
    ['POST /api/tokens/:chain/:tokenId/freeze', TokensController.prototype.freeze],
    ['POST /api/tokens/:chain/:tokenId/unfreeze', TokensController.prototype.unfreeze],
    ['POST /api/tokens/:chain/:tokenId/kyc/enable', TokensController.prototype.enableKyc],
    ['POST /api/tokens/:chain/:tokenId/kyc/disable', TokensController.prototype.disableKyc],
    ['POST /api/tokens/:chain/:tokenId/wipe', TokensController.prototype.wipe],
    ['POST /api/transfers', TransfersController.prototype.execute],
  ])('%s is owner-only', (_route, handler) => {
    expect(Reflect.getMetadata(IS_APP_OWNER_ONLY_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(AppOwnerOnlyGuard);
  });
});
