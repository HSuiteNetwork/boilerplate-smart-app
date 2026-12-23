/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { type Provider } from '@angular/core';
import { WALLET_PORT, type WalletPort } from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore, SubmissionController } from '@hsuite/native-connect-widget-shell';

/**
 * The shared wallet "engine" for the standalone DEX: one AccountSelectionStore
 * + one SubmissionController over WALLET_PORT, provided at ROOT so the DEX
 * modal (opened in the root injector via ModalController) resolves the same
 * instances. See docs/decisions/2026-06-26-xrpl-dex-wallet-engine-adoption.md.
 *
 * Scope rationale (review: "scope SubmissionController per surface"): root is
 * REQUIRED here, not incidental. Ionic's ModalController instantiates the
 * swap-confirmation modal in the root environment injector, so a
 * component-scoped controller would not resolve there (NG0201) and the modal
 * could not drive the shared in-flight/terminal result banner. Cross-surface
 * contamination is a non-issue: the standalone and the embedded wallet are
 * separate app instances (never the same process), and each hosts exactly one
 * DEX surface — there is no second consumer of these singletons to leak
 * submit-flight state into. If a future build ever mounts two DEX surfaces in
 * one app, give each its own CHILD injector here (and pass it to
 * modalCtrl.create) rather than sharing root — do not naively narrow the scope.
 */
export const WALLET_ENGINE_PROVIDERS: Provider[] = [
  {
    provide: AccountSelectionStore,
    useFactory: (port: WalletPort): AccountSelectionStore => new AccountSelectionStore(port),
    deps: [WALLET_PORT],
  },
  {
    provide: SubmissionController,
    useFactory: (port: WalletPort, store: AccountSelectionStore): SubmissionController =>
      new SubmissionController(port, store),
    deps: [WALLET_PORT, AccountSelectionStore],
  },
];
