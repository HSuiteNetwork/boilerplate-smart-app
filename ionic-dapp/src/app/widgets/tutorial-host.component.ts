/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { ChangeDetectionStrategy, Component } from '@angular/core';
import { AppHostOutletComponent } from '@hsuite/native-connect-widget-shell';

import { TUTORIAL_APP } from './app-registry';

/**
 * Mounts the starter's hosted app through the generic AppHostOutletComponent —
 * the same renderer the wallet uses — with APP_HOST_BINDING provided at root
 * (StandaloneAppHostBinding, app.module.ts). Point `app` at your own HostedApp
 * to render your app as the "example" tab.
 */
@Component({
  selector: 'app-tutorial-host',
  standalone: true,
  imports: [AppHostOutletComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<hs-app-host-outlet [app]="app" />`,
})
export class TutorialHostComponent {
  protected readonly app = TUTORIAL_APP;
}
