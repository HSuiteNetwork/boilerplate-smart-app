/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { NgModule } from '@angular/core';
import { BrowserModule } from '@angular/platform-browser';
import { HTTP_INTERCEPTORS, HttpClientModule } from '@angular/common/http';
import { RouteReuseStrategy } from '@angular/router';

import { IonicModule, IonicRouteStrategy } from '@ionic/angular';
import { provideIonicAngular } from '@ionic/angular/standalone';

import {
  HEDERA_HOST_WALLET_PARENT_ORIGINS,
  provideHederaHostWalletAskOnLoad,
  provideWalletUi,
} from '@hsuite/native-connect-angular';
import { APP_HOST_BINDING } from '@hsuite/native-connect-widget-shell';
import { StandaloneWalletAdapter, WALLET_PORT } from '@hsuite/native-connect-wallet-adapters';

import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from './app.component';
import { StandaloneAppHostBinding } from './providers/standalone-app-host.binding';
import { WALLET_ENGINE_PROVIDERS } from './providers/wallet-engine.providers';
import { SmartAppAuthInterceptor } from './providers/smart-app-auth.interceptor';
import { provideSmartAppCustomerSession } from './providers/customer-session.providers';
import { pinnedNetworkFrom } from './providers/connection-network';
import { environment } from '../environments/environment';

/**
 * Origins HashPack frames a dApp from: its web wallet, and its mobile apps'
 * WebViews (Capacitor on iOS, the older Ionic scheme, and Android).
 */
const HASHPACK_ORIGINS: readonly string[] = [
  'https://wallet.hashpack.app',
  'capacitor://localhost',
  'ionic://localhost',
  'https://localhost',
];

@NgModule({
  declarations: [AppComponent],
  // HttpClientModule: services that talk to the smart-app inject HttpClient
  // (BaaS auth/database/rules calls), so the provider is registered here once
  // for every hosted widget.
  imports: [BrowserModule, HttpClientModule, IonicModule.forRoot(), AppRoutingModule],
  providers: [
    // BUG A fix: the app renders @ionic/angular/standalone components, so the
    // standalone Ionic runtime must be initialized (with an explicit mode) — without
    // this, standalone components compute mode=undefined (collapsed/invisible modals).
    provideIonicAngular({ mode: 'md' }),
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    // Root-provided so any modal opened via ModalController in the root injector
    // and the standalone bridge services resolve one WALLET_PORT.
    StandaloneWalletAdapter,
    { provide: WALLET_PORT, useExisting: StandaloneWalletAdapter },
    // Wallet-engine: one AccountSelectionStore + one SubmissionController over the
    // root WALLET_PORT, so a hosted app and any root-opened modal share the audited
    // single-flight / terminal-timeout / submit-time re-validation engine.
    ...WALLET_ENGINE_PROVIDERS,
    // App-host contract (Task 2.2): the generic AppHostOutletComponent resolves
    // this binding to build each hosted app's mount injector. The standalone
    // binding is a thin fall-through child — WALLET_PORT + the engine above
    // stay root-scoped on purpose (ModalController rationale in
    // wallet-engine.providers.ts).
    { provide: APP_HOST_BINDING, useClass: StandaloneAppHostBinding },
    // Customer-session bearer on every smart-app call (cluster-mode guard).
    // Root-level so hosted widgets stay auth-agnostic; retries once on 401.
    // The session follows the AccountSelectionStore's account over WALLET_PORT,
    // and a disconnect revokes it on the host (TabsPage injects the coordinator).
    ...provideSmartAppCustomerSession(),
    { provide: HTTP_INTERCEPTORS, useClass: SmartAppAuthInterceptor, multi: true },
    // Wallet UI: <hsuite-wallet-button> in the navbar (connect modal, account
    // menu, session-grouped accounts) reads this config through WalletUiService.
    provideWalletUi({
      appId: environment.appId ?? 'boilerplate',
      appName: environment.appName,
      appDescription: 'Native Connect dApp starter',
      projectId: environment.walletConnectProjectId,
      walletUrl: environment.walletUrl,
      // Pinned from environment config so the dApp decides the network — the
      // modal hides its network chip.
      network: pinnedNetworkFrom(environment.networkId),
      // The shell is multi-ledger (smart-app auth signs in with the account the
      // app shows): one WalletConnect row per ledger.
      ledgers: ['hedera', 'xrpl'],
    }),
    // Opened inside HashPack's dApp browser, the WalletConnect modal's deep link
    // cannot open the app the page already runs in. These two hand the Hedera
    // pairing link to HashPack instead: its origins are named (a page that
    // frames the dApp gets the link, so no other page is trusted), and it is
    // asked as the app starts, because asked only on connect it answers too
    // late. Remove both to always use the modal.
    { provide: HEDERA_HOST_WALLET_PARENT_ORIGINS, useValue: HASHPACK_ORIGINS },
    provideHederaHostWalletAskOnLoad(),
  ],
  bootstrap: [AppComponent],
})
export class AppModule {}
