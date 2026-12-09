import { Injectable, inject } from '@angular/core';
import {
  WALLET_PORT,
  WalletPortException,
  type LedgerId,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore, SubmissionController } from '@hsuite/native-connect-widget-shell';
import type { LedgerAccount } from '@hsuite/native-connect-types';

/**
 * Standalone bridge. The XRPL-DEX widget (descended from the hardcoded
 * wallet widget) expects the wallet app's `WalletStateService`. In the dApp
 * shell there is no embedded wallet: signing goes over `WALLET_PORT`
 * (StandaloneWalletAdapter -> WalletConnect). This adapter maps the widget's
 * calls onto the port. The wallet performs password/biometric step-up REMOTELY,
 * so the embedded `PIN_REQUIRED` path is never taken here.
 */
@Injectable({ providedIn: 'root' })
export class WalletStateService {
  private readonly port = inject(WALLET_PORT);
  private readonly store = inject(AccountSelectionStore);
  private readonly controller = inject(SubmissionController);

  /** The shared single-flight, timeout-safe submit engine (Task 1 root wiring). */
  get submission(): SubmissionController {
    return this.controller;
  }

  /**
   * Resolve a DEX address (the widget works in address strings) to the granted
   * `PortAccount` and pin it on the shared `AccountSelectionStore`, so the
   * controller's submit-time `assertSubmittable()` re-validation sees this exact
   * selection. Throws `WalletPortException({type:'account-unavailable'})` when the
   * address is not in the granted set — no silent payer swap, no signing.
   */
  selectByAddress(address: string, ledgerId: LedgerId): void {
    const match = this.port
      .accounts()
      .find((a) => a.address === address && a.ledgerId === ledgerId);
    if (!match) {
      throw new WalletPortException({ type: 'account-unavailable' });
    }
    this.store.selectAccount(match);
  }

  /**
   * Granted, signable accounts. The port's `PortAccount` carries the
   * `address`/`ledgerId` the widget reads; the cast is the adapter boundary
   * between the port's account shape and the widget's `LedgerAccount` typing
   * (runtime-compatible).
   */
  accounts(): LedgerAccount[] {
    return this.port.accounts() as unknown as LedgerAccount[];
  }
}
