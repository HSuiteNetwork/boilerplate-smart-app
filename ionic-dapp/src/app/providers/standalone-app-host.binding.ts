/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { Injectable, Injector } from '@angular/core';
import type { AppHostBinding, HostedApp } from '@hsuite/native-connect-widget-shell';

/**
 * @class StandaloneAppHostBinding
 * The STANDALONE side of the generic app-host contract
 * (`@hsuite/native-connect-widget-shell`): the trusted/first-party binding this
 * dApp provides under `APP_HOST_BINDING` so `AppHostOutletComponent` can
 * mount hosted apps (the DEX today, any future app) the same way the wallet
 * does with its embedded binding.
 *
 * Deliberately a THIN child injector — the inverse of the wallet's
 * `EmbeddedAppHostBinding`:
 *
 * - NO deny-shadow, NO gating: this app IS the dApp; root services resolve
 *   straight through.
 * - The capability surface (WALLET_PORT + SubmissionController +
 *   AccountSelectionStore) is NOT re-provided here. It falls through to the
 *   app root, where `app.module.ts` wires `StandaloneWalletAdapter` +
 *   `WALLET_ENGINE_PROVIDERS`. Root scope is REQUIRED, not incidental:
 *   Ionic's ModalController instantiates the swap-confirmation modal in the
 *   root injector, so a per-mount engine would split the shared
 *   in-flight/terminal banner state (see wallet-engine.providers.ts).
 *
 * The child injector exists as the per-mount attachment point: future
 * app-local providers (per-app identity, per-app config) belong here, never
 * at root.
 */
@Injectable()
export class StandaloneAppHostBinding implements AppHostBinding {
  createInjector(app: HostedApp, parent: Injector): Injector {
    return Injector.create({
      name: `standalone-app-host:${app.id}`,
      providers: [],
      parent,
    });
  }
}
