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
 * @fileoverview Contract conformance for the STANDALONE app-host binding
 * (app-host plan, Tasks 2.1 + 3.2/Phase 3b).
 *
 * The standalone binding is the trusted/first-party side of the generic
 * `AppHostBinding` contract: a thin child injector that lets the capability
 * surface FALL THROUGH to the app root, where `app.module.ts` provides
 * `StandaloneWalletAdapter` + `WALLET_PORT` + `WALLET_ENGINE_PROVIDERS`.
 * Two properties are load-bearing and asserted here:
 *
 * 1. NO deny-shadow / NO gating — unlike the wallet's embedded binding,
 *    root services resolve straight through (this app IS the dApp).
 * 2. The engine is NOT re-provided per mount: Ionic's ModalController
 *    instantiates the swap-confirmation modal in the ROOT injector, so a
 *    per-mount SubmissionController would split the in-flight/terminal
 *    banner state (see wallet-engine.providers.ts scope rationale). The
 *    mount injector MUST resolve the SAME root instances.
 *
 * Phase 3b: this file also runs the SHARED conformance suite from
 * `@hsuite/native-connect-widget-shell/testing` — the same checks the wallet's
 * EmbeddedAppHostBinding passes — closing the "one contract, two bindings"
 * proof from the standalone side.
 */

import { describe, it, expect } from 'vitest';
import { Injector, InjectionToken, signal, type StaticProvider, type Type } from '@angular/core';

import type { HostedApp } from '@hsuite/native-connect-widget-shell';
import { describeAppHostBindingConformance } from '@hsuite/native-connect-widget-shell/testing';
import {
  StandaloneWalletAdapter,
  WALLET_PORT,
  type PortAccount,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore, SubmissionController } from '@hsuite/native-connect-widget-shell';

import { StandaloneAppHostBinding } from './standalone-app-host.binding';
import { WALLET_ENGINE_PROVIDERS } from './wallet-engine.providers';

class ProbeApp {}

const ROOT_SENTINEL = new InjectionToken<{ sentinel: string }>('STANDALONE_SPEC_ROOT_SENTINEL');
const rootService = { sentinel: 'root-fall-through' };

/**
 * Port stub carried under the REAL StandaloneWalletAdapter token, exactly as
 * app.module.ts aliases it (`WALLET_PORT -> useExisting: StandaloneWalletAdapter`).
 * Constructing the real adapter would drag the whole angular-sdk service graph
 * into this spec; identity (not construction) is what the binding must preserve.
 */
function buildRootInjector(): Injector {
  const portStub = {
    accounts: signal<PortAccount[]>([]),
    suggestedAccount: signal<PortAccount | null>(null),
  };
  return Injector.create({
    name: 'standalone-spec-root',
    providers: [
      { provide: StandaloneWalletAdapter, useValue: portStub },
      { provide: WALLET_PORT, useExisting: StandaloneWalletAdapter },
      ...(WALLET_ENGINE_PROVIDERS as StaticProvider[]),
      { provide: ROOT_SENTINEL, useValue: rootService },
    ] as StaticProvider[],
  });
}

function hostedApp(): HostedApp {
  return { id: 'example', component: ProbeApp as Type<unknown> };
}

// Phase 3b: the SHARED suite — identical checks to the embedded binding's run.
describeAppHostBindingConformance({
  name: 'StandaloneAppHostBinding',
  createBinding: () => new StandaloneAppHostBinding(),
  createParent: buildRootInjector,
  createApp: hostedApp,
  capabilities: {
    walletPort: WALLET_PORT,
    accountSelectionStore: AccountSelectionStore,
    submissionController: SubmissionController,
  },
});

describe('StandaloneAppHostBinding — standalone-specific guarantees', () => {
  function mount() {
    const parent = buildRootInjector();
    const injector = new StandaloneAppHostBinding().createInjector(hostedApp(), parent);
    return { parent, injector };
  }

  it('resolves WALLET_PORT to the ROOT StandaloneWalletAdapter instance (no re-provide)', () => {
    const { parent, injector } = mount();
    expect(injector.get(WALLET_PORT)).toBe(parent.get(WALLET_PORT));
    expect(injector.get(WALLET_PORT)).toBe(parent.get(StandaloneWalletAdapter));
  });

  it('engine falls through to the ROOT singletons (ModalController/banner state stays shared)', () => {
    const { parent, injector } = mount();
    expect(injector.get(SubmissionController)).toBe(parent.get(SubmissionController));
    expect(injector.get(AccountSelectionStore)).toBe(parent.get(AccountSelectionStore));
  });

  it('does NOT gate: arbitrary root services resolve straight through', () => {
    const { parent, injector } = mount();
    expect(injector.get(ROOT_SENTINEL)).toBe(rootService);
    expect(injector.get(ROOT_SENTINEL)).toBe(parent.get(ROOT_SENTINEL));
  });

  it('still creates a per-mount child injector (future app-local providers attach here)', () => {
    const { parent, injector } = mount();
    expect(injector).not.toBe(parent);
  });
});
