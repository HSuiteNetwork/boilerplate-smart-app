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
 * Task 1 (wallet-engine adoption): the root DI wiring resolves ONE shared
 * AccountSelectionStore and a SubmissionController bound to that same store,
 * both as singletons, over the host's WALLET_PORT.
 */

import { describe, it, expect } from 'vitest';
import { Injector, signal } from '@angular/core';
import { WALLET_PORT, type PortAccount } from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore, SubmissionController } from '@hsuite/native-connect-widget-shell';
import { WALLET_ENGINE_PROVIDERS } from './wallet-engine.providers';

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

describe('WALLET_ENGINE_PROVIDERS', () => {
  it('resolves one shared store and a controller bound to it', () => {
    const injector = Injector.create({
      providers: [
        { provide: WALLET_PORT, useValue: makePort([acct('rA')]) },
        ...WALLET_ENGINE_PROVIDERS,
      ],
    });
    const store = injector.get(AccountSelectionStore);
    const controller = injector.get(SubmissionController);
    expect(store).toBeInstanceOf(AccountSelectionStore);
    expect(controller).toBeInstanceOf(SubmissionController);
    // singleton: the same injector returns the same instances every time.
    expect(injector.get(AccountSelectionStore)).toBe(store);
    expect(injector.get(SubmissionController)).toBe(controller);
  });

  it('binds the controller to the same store the injector resolves (assertSubmittable shares state)', () => {
    const injector = Injector.create({
      providers: [
        { provide: WALLET_PORT, useValue: makePort([acct('rA'), acct('rB')]) },
        ...WALLET_ENGINE_PROVIDERS,
      ],
    });
    const store = injector.get(AccountSelectionStore);
    const controller = injector.get(SubmissionController);

    // Pin an account on the shared store, then prove the controller's
    // re-validation (assertSubmittable) sees that same pinned selection.
    store.selectAccount(acct('rB'));
    let revalidated: PortAccount | undefined;
    void controller.submit(async (account) => {
      revalidated = account;
      return 'cGF5bG9hZA=='; // base64("payload")
    });
    expect(revalidated?.address).toBe('rB');
  });
});
