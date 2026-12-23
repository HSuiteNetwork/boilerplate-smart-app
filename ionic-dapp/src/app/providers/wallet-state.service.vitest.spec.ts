/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

/**
 * Task 2 (wallet-engine adoption): WalletStateService bridges the DEX's
 * address-based account flow onto the shared AccountSelectionStore. Pinning a
 * granted address makes submit-time re-validation (assertSubmittable) return it;
 * an unknown address is rejected with a WalletPortException('account-unavailable')
 * before any signing can happen.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { Injector, signal } from '@angular/core';
import {
  WALLET_PORT,
  WalletPortException,
  type PortAccount,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore, SubmissionController } from '@hsuite/native-connect-widget-shell';
import { WALLET_ENGINE_PROVIDERS } from './wallet-engine.providers';
import { WalletStateService } from './wallet-state.service';

const acct = (address: string): PortAccount =>
  ({ address, ledgerId: 'xrpl', networkId: 'xrpl:testnet' }) as PortAccount;

function makePort(accounts: PortAccount[]) {
  return {
    version: 1,
    accounts: signal(accounts),
    suggestedAccount: signal(accounts[0] ?? null),
    submit: async () => ({ txHash: 'HASH' }),
    submitBatch: async () => ({ txHash: 'HASH' }),
    signMessage: async () => ({ signature: 's', publicKey: 'p', algorithm: 'a' }),
  };
}

function setup(accounts: PortAccount[]) {
  const injector = Injector.create({
    providers: [
      { provide: WALLET_PORT, useValue: makePort(accounts) },
      ...WALLET_ENGINE_PROVIDERS,
      WalletStateService,
    ],
  });
  return {
    svc: injector.get(WalletStateService),
    store: injector.get(AccountSelectionStore),
    controller: injector.get(SubmissionController),
  };
}

describe('WalletStateService.selectByAddress', () => {
  it('pins the granted account so submit re-validation (assertSubmittable) returns it', () => {
    const { svc, store } = setup([acct('rA'), acct('rB')]);

    svc.selectByAddress('rB', 'xrpl');

    expect(store.assertSubmittable().address).toBe('rB');
  });

  it('throws account-unavailable for an unknown address', () => {
    const { svc } = setup([acct('rA'), acct('rB')]);

    let thrown: unknown;
    try {
      svc.selectByAddress('rZ', 'xrpl');
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(WalletPortException);
    expect((thrown as WalletPortException).error.type).toBe('account-unavailable');
  });

  it('throws account-unavailable when the address matches but the ledgerId does not', () => {
    const { svc } = setup([acct('rA')]);

    expect(() => svc.selectByAddress('rA', 'hedera')).toThrowError(
      /account-unavailable/i,
    );
  });
});

describe('WalletStateService.submission', () => {
  it('exposes the shared SubmissionController singleton', () => {
    const { svc, controller } = setup([acct('rA')]);

    expect(svc.submission).toBe(controller);
    expect(svc.submission).toBeInstanceOf(SubmissionController);
  });
});

describe('WalletStateService source hygiene — dead embedded-PIN surface removed (Task 4)', () => {
  const src = readFileSync(
    fileURLToPath(new URL('./wallet-state.service.ts', import.meta.url)),
    'utf8',
  );

  it('no longer exposes verifyPasswordForTransaction', () => {
    expect(src).not.toMatch(/verifyPasswordForTransaction/);
  });

  it('has no dead PIN-retry submit surface (skipAuth/sessionId)', () => {
    // A standalone hosted app signs REMOTELY over WALLET_PORT via the shared
    // SubmissionController. The legacy req-object
    // `submitTransaction({ sessionId, payload, skipAuth, ... })` was the
    // embedded-PIN retry plumbing — unreachable here and now deleted.
    expect(src).not.toMatch(/skipAuth/);
    expect(src).not.toMatch(/sessionId/);
  });

  it('no longer re-implements base64 (the dead submit surface owned the only use)', () => {
    // bytesToBase64 / PortAccount were only used by the deleted req-object
    // submitTransaction; with it gone, neither import remains.
    expect(src).not.toMatch(/bytesToBase64/);
    expect(src).not.toMatch(/uint8ToBase64/);
    expect(src).not.toMatch(/btoa\s*\(/);
  });
});
