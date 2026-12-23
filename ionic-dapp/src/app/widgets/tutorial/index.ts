/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * Public surface of the tutorial CONTENT package — the single mountable root
 * component + its routes. Any host (this standalone dApp, or the HSuite wallet)
 * consumes exactly these two: mount `TutorialComponent` through the App Host
 * outlet, supply `TUTORIAL_CONTENT_ROUTES` as its children.
 *
 * This is the content-package convention (mirrors the wallet's
 * `freemium/<name>/<name>-dapp-content/index.ts`). Export ONLY the root
 * component and the routes const — nothing else leaks out. The wallet-side
 * manifest that graduates this package lives in `tutorial.widget.ts`.
 */
export { TutorialComponent } from './tutorial.component';
export { TUTORIAL_CONTENT_ROUTES } from './tutorial.routes';
