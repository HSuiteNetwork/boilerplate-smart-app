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
import { RouterModule, Routes } from '@angular/router';
import { TabsPage } from './tabs.page';
import { TutorialHostComponent } from '../widgets/tutorial-host.component';

const routes: Routes = [
  {
    path: 'tabs',
    component: TabsPage,
    children: [
      {
        // Home = the marketing landing (website/ module, minus its own navbar —
        // the shell provides the chrome).
        path: 'home',
        loadChildren: () => import('../website/website.module').then((m) => m.WebsiteModule),
      },
      {
        // Tab 2 mounts the developer TUTORIAL through the App Host contract
        // (<hs-app-host-outlet> → TUTORIAL_APP): the "Your app runs here"
        // scaffold that documents how to swap in your own app. Rename this path
        // to your app's name when you swap the tutorial out — the id in
        // tabs.page.ts and the CTA in website/home/home.page.html must match.
        path: 'example',
        component: TutorialHostComponent,
      },
      {
        path: '',
        redirectTo: '/tabs/home',
        pathMatch: 'full',
      },
    ],
  },
  {
    path: '',
    redirectTo: '/tabs/home',
    pathMatch: 'full',
  },
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
})
export class TabsPageRoutingModule {}
