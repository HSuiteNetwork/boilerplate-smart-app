/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { Routes } from '@angular/router';
import { TutorialComponent } from './tutorial.component';

/**
 * The content package's routes — one half of its public surface (the other is the
 * root component). A host mounts the root and supplies these as its children.
 *
 * The tutorial is a single view, so this is just the default route. A real app
 * lists its sub-pages here with lazy `loadChildren` + a `'' → redirect` default,
 * e.g.
 *
 *   { path: 'swap',    loadChildren: () => import('./pages/swap/swap.module').then(m => m.SwapModule) },
 *   { path: '',        redirectTo: 'swap', pathMatch: 'full' },
 *
 * Keep all navigation INSIDE this const — the host knows nothing about the internals.
 */
export const TUTORIAL_CONTENT_ROUTES: Routes = [
  { path: '', component: TutorialComponent },
];
