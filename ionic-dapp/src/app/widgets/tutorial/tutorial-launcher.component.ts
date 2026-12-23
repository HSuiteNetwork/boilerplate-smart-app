/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { Router } from '@angular/router';

/**
 * The marketplace TILE the wallet renders in its app grid for a `wallet-fullscreen`
 * smart-app. Tapping it routes to the fullscreen mount the host registers at
 * `/<manifest.id>` (see `docs/ai/wallet-handoff.md`). It is intentionally tiny —
 * the real app is the content package (`index.ts`), not this tile.
 *
 * This tile is only exercised inside the wallet host (which owns the `/<id>`
 * route); standalone, the boilerplate mounts the content directly via
 * `app-registry.ts`. It is shipped so the manifest is copy-paste-complete for the
 * HSuite team.
 */
@Component({
  selector: 'app-tutorial-launcher',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" class="launcher-tile" (click)="open()">
      <ion-icon name="grid-outline"></ion-icon>
      <span>Open</span>
    </button>
  `,
  styles: [
    `
      .launcher-tile {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 10px 16px;
        border: 1px solid var(--ion-color-primary);
        border-radius: 12px;
        background: transparent;
        color: var(--ion-color-primary);
        cursor: pointer;
      }
    `,
  ],
})
export class TutorialLauncherComponent {
  private readonly router = inject(Router);

  /** Route to the fullscreen mount the wallet registers at `/<manifest.id>`. */
  protected open(): void {
    this.router.navigateByUrl('/my-smart-app'); // ⟵ CHANGE — must equal manifest.id in tutorial.widget.ts
  }
}
