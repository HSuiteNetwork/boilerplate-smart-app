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
import { IonContent } from '@ionic/angular/standalone';

interface TutorialStep {
  title: string;
  file: string;
  desc: string;
  snippet?: string;
}

/**
 * Static tutorial widget — the starter's only hosted app. It documents, with real
 * file paths, how to replace this placeholder with your own app. Pure presentational:
 * no services injected, theming inherited from the shell's promoted FACILE skin.
 */
@Component({
  selector: 'app-tutorial',
  standalone: true,
  imports: [IonContent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./tutorial.component.scss'],
  template: `
    <ion-content class="tutorial-content">
      <div class="tutorial-wrap">
        <h1 class="hero-title">Your app runs here.</h1>
        <p class="hero-sub">
          This tab is a hosted app mounted through the App Host contract. Follow the
          steps to swap it for your own — the shell (wallet, theming, navigation) is
          already wired.
        </p>

        @for (step of steps; track step.file; let i = $index) {
          <div class="step">
            <div class="step-n">{{ i + 1 }}</div>
            <div class="step-body">
              <div class="step-title">{{ step.title }}</div>
              <p class="step-desc">{{ step.desc }}</p>
              <code class="step-file">{{ step.file }}</code>
              @if (step.snippet) {
                <pre class="step-snippet">{{ step.snippet }}</pre>
              }
            </div>
          </div>
        }
      </div>
    </ion-content>
  `,
})
export class TutorialComponent {
  protected readonly steps: TutorialStep[] = [
    {
      title: 'Create your widget component',
      file: 'src/app/widgets/<your-app>/<your-app>.component.ts',
      desc: 'A standalone Angular component is the root of your app. Start from this tutorial component as a template.',
    },
    {
      title: 'Register it as a HostedApp',
      file: 'src/app/widgets/app-registry.ts',
      desc: 'Export a HostedApp { id, component }. The id names your app; the component is what mounts. The URL comes from the tab route, not from this id.',
      snippet: `export const MY_APP: HostedApp = {\n  id: 'my-app',\n  component: MyAppStandalone,\n};`,
    },
    {
      title: 'Point the host at your app',
      file: 'src/app/widgets/tutorial-host.component.ts',
      desc: 'The host wraps <hs-app-host-outlet [app]="app" />. Set app to your HostedApp (or add a new host component).',
    },
    {
      title: 'Add the route and tab',
      file: 'src/app/tabs/tabs-routing.module.ts + tabs.page.ts',
      desc: 'Add a child route whose component is your host, and a tabs-array entry whose id matches that route path (path/label/icon).',
    },
    {
      title: 'Use the wallet',
      file: 'src/app/app.module.ts (already wired)',
      desc: 'Inject WALLET_PORT to sign/submit, AccountSelectionStore for the active account, SubmissionController for the in-flight/terminal banner. All are root-provided.',
      snippet: `private readonly port = inject(WALLET_PORT);\nprivate readonly accounts = inject(AccountSelectionStore);`,
    },
  ];
}
