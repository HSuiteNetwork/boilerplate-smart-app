/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { Injectable, inject } from '@angular/core';
import {
  WALLET_PORT,
  type SignMessageResult,
  type SignResult,
  type SubmitResult,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore } from '@hsuite/native-connect-widget-shell';

/**
 * WALLET_PORT migration Phase 2 bridge: atomic sign+submit over the
 * `WALLET_PORT` seam, replacing direct `TransactionService.signAndSubmit`
 * call sites (strangler — one call site at a time).
 *
 * What changes vs the direct SDK call:
 * - the account is re-validated at submit time via
 *   `AccountSelectionStore.assertSubmittable()` (throws
 *   `{type:'account-unavailable'}` if the active account vanished or is a
 *   `msig:`/hollow account) — the SDK path had no such guard;
 * - failures normalize to the `WalletPortError` union
 *   (`WalletPortException`) instead of ad-hoc SDK errors;
 * - the result field is the port's `txHash` (the SDK's `transactionId`).
 *
 * What does NOT change: the standalone adapter maps `submit()` verbatim onto
 * the same `TransactionService.signAndSubmit(payload)` the sites called
 * before (payload passed through untouched, signer = the wallet's active
 * account), so on-wire behaviour is identical.
 */
@Injectable({ providedIn: 'root' })
export class WalletPortSubmitService {
  private readonly port = inject(WALLET_PORT);
  private readonly store = inject(AccountSelectionStore);

  /** Sign + submit `payload` with the active (re-validated) account. */
  async submit(payload: string): Promise<SubmitResult> {
    const account = this.store.assertSubmittable();
    return this.port.submit({
      ledgerId: account.ledgerId,
      networkId: account.networkId,
      account,
      payload,
    });
  }

  /**
   * Sign an arbitrary message with the active (re-validated) account —
   * Phase 3 (auth challenge). The port result GUARANTEES
   * `{signature, publicKey, algorithm}` (MessageSignResultSchema makes all
   * three always-required; the adapter fails closed otherwise), so callers
   * need no `signedPayload`/account-publicKey fallbacks. Timeout semantics
   * are the port's own: `{type:'timeout'}` is TERMINAL — the wallet may have
   * signed; callers must never auto-retry.
   */
  async signMessage(message: string): Promise<SignMessageResult> {
    const account = this.store.assertSubmittable();
    return this.port.signMessage({ account, message, encoding: 'utf-8' });
  }

  /**
   * Phase 5 (v2): sign WITHOUT submitting — the co-sign quorum flow (owner
   * signs locally → smart-app adds the validator co-signature → the app
   * broadcasts). Gate the UI on `signOnly()` first: hosts with no gated
   * sign-only path throw `{type:'unsupported'}` here.
   */
  async sign(payload: string): Promise<SignResult> {
    const account = this.store.assertSubmittable();
    return this.port.sign({
      ledgerId: account.ledgerId,
      networkId: account.networkId,
      account,
      payload,
    });
  }

  /** Render-time capability gate for sign-only (co-sign) actions. */
  signOnly(): boolean {
    return this.port.getCapabilities().signOnly;
  }
}
