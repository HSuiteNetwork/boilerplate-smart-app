/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { HsuiteWidget, WidgetManifestV2 } from '@hsuite/native-connect-types';
import { TutorialLauncherComponent } from './tutorial-launcher.component';

/**
 * THE WALLET-HANDOFF ARTIFACT. This is the exact `HsuiteWidget` object the HSuite
 * wallet's `WIDGET_REGISTRY` stores to list and mount your app — the same shape as
 * the wallet's own `freemium/showcase/showcase.widget.ts`. Deliver this file (plus
 * the content package's `index.ts`) and the HSuite team's work is TWO lines: one
 * `WIDGET_REGISTRY` entry and one `app.routes.ts` block. See `docs/ai/wallet-handoff.md`.
 *
 * Fill in every `⟵ CHANGE` before handing off. `component` is the marketplace tile
 * (grid icon); the real app is the content package, mounted at `/<id>` fullscreen.
 */
export const boilerplateWidget: HsuiteWidget = {
  manifest: {
    id: 'my-smart-app',                              // ⟵ CHANGE — kebab-case, unique; also the fullscreen route
    name: 'My Smart App',                            // ⟵ CHANGE
    description: 'A smart-app built on the HSuite boilerplate.', // ⟵ CHANGE
    version: '1.0.0',                                // ⟵ CHANGE — semver of your app
    author: 'Your name or org',                      // ⟵ CHANGE
    type: 'free',                                    // ⟵ CHANGE — free | freemium | subscription | one-time
    category: 'tools',                               // ⟵ CHANGE — defi | nft | analytics | security | news | tools | gaming
    size: 'icon',
    icon: 'grid-outline',                            // ⟵ CHANGE — ionicon name or an SVG path

    // V2 experience descriptors — a fork-and-go smart-app renders fullscreen.
    experienceType: 'smart-app',
    executionContext: 'wallet-fullscreen',
    targetAudience: 'end-user',

    // ⟵ CHANGE — consent gate: the wallet shows these to the user before mounting.
    permissions: [
      { permission: 'read:accounts', reason: 'Show the connected account.', optional: false },
      { permission: 'sign:transactions', reason: 'Submit your actions to the network.', optional: false },
      // add 'read:balances' / 'sign:messages' / 'network:external' as your app needs
    ],
    accountAccess: 'single',                         // ⟵ CHANGE — none | single | multiple | all

    // Availability + listing.
    supportedNetworks: ['xrpl:testnet'],             // ⟵ CHANGE — 'ledger:network' this app targets
    apiEndpoints: [],                                // whitelisted external hosts your app calls
    networkAccess: true,
    tags: ['smart-app', 'hsuite'],                   // ⟵ CHANGE — lowercase
    dateCreated: '2026-07-23',                       // ⟵ CHANGE — ISO date
    previewImage: '',                                // ⟵ CHANGE — marketplace preview
    screenshots: [],                                 // ⟵ CHANGE — ≥ 2 recommended

    // Rendering flags.
    themeCompatible: true,
    responsive: true,
    hasFullPage: true,
  } as WidgetManifestV2,

  // The marketplace tile. The wallet renders this in its app grid; tapping it
  // routes to the fullscreen mount at `/<manifest.id>`.
  component: TutorialLauncherComponent,
};
