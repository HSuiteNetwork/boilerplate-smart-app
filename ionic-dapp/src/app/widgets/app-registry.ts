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
import type { HostedApp } from '@hsuite/native-connect-widget-shell';

import { TutorialComponent } from './tutorial';

/**
 * The starter's single hosted app: a static tutorial that documents how to plug
 * your own app into this shell. It mounts through the same App Host contract the
 * DEX used — swapping this for a real app is one registry entry + one host import.
 */
@Component({
  selector: 'app-tutorial-standalone',
  standalone: true,
  imports: [TutorialComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-tutorial />`,
  styles: [
    `
      :host { display: contents; }
    `,
  ],
})
export class TutorialStandaloneApp {}

/** Registry of apps this host can mount. Add your HostedApp here. */
export const TUTORIAL_APP: HostedApp = {
  id: 'example',
  component: TutorialStandaloneApp,
};
