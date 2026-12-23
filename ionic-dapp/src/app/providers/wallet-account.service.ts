/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { Injectable, Signal, computed, inject } from '@angular/core';
import {
  resolvePortPublicKey,
  type PortAccount,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore } from '@hsuite/native-connect-widget-shell';

/**
 * WALLET_PORT migration Phase 4 bridge: account READS over the WALLET_PORT
 * seam, replacing direct `WalletContextService.context().activeAccount`
 * reads (strangler — the connect/pairing UI stays on the SDK).
 *
 * Reads go through the root `AccountSelectionStore` so the address a page
 * DISPLAYS is provably the account `WalletPortSubmitService` SIGNS with
 * (both resolve `store.activeAccount()` / `assertSubmittable()` on the same
 * root store). `publicKey` resolves via the contract's single
 * `resolvePortPublicKey` helper and is honestly `undefined` when the grant
 * carries no key (PortAccount.publicKey is optional — callers must
 * tolerate it).
 */
@Injectable({ providedIn: 'root' })
export class WalletAccountService {
  private readonly store = inject(AccountSelectionStore);

  /** The active (pinning-aware) account; null when no wallet is granted. */
  readonly activeAccount: Signal<PortAccount | null> = computed(() =>
    this.store.activeAccount(),
  );

  /** Active account address, or null when disconnected. */
  activeAddress(): string | null {
    return this.store.activeAccount()?.address ?? null;
  }

  /** Active account ledger id ('xrpl' | 'hedera' | …), or null. */
  activeLedgerId(): string | null {
    return this.store.activeAccount()?.ledgerId ?? null;
  }

  /** Active account public key via resolvePortPublicKey — may be undefined. */
  activePublicKey(): string | undefined {
    const account = this.store.activeAccount();
    if (!account) return undefined;
    return resolvePortPublicKey(account.publicKey, account.metadata?.['publicKey']);
  }
}
