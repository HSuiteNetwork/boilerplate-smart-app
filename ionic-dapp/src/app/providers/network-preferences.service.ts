import { Injectable, inject } from '@angular/core';
import { WALLET_PORT } from '@hsuite/native-connect-wallet-adapters';

/**
 * Standalone bridge. The widget asks for the user-selected network per
 * ledger. In the standalone shell the network is pinned by the connected
 * account, so we derive it from the first granted account of that ledger
 * (callers fall back to a sane default, e.g. `'xrpl:mainnet'`).
 */
@Injectable({ providedIn: 'root' })
export class NetworkPreferencesService {
  private readonly port = inject(WALLET_PORT);

  getSelected(ledgerId: string): string | null {
    const account = this.port.accounts().find((a) => a.ledgerId === ledgerId);
    return account ? account.networkId : null;
  }
}
