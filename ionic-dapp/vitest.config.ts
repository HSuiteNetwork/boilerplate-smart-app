/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

/**
 * Vitest runner for the xrpl-dex ionic-dapp.
 *
 * The dapp's `ng test` (Karma/Jasmine) target is left intact; this is an
 * additive Vitest lane (`test:vitest`).
 *
 * DE-VENDORED (Phase 4): the `@hsuite/native-connect-*` packages resolve
 * from node_modules via their published `exports` (widget-shell 0.1.1 ships
 * the app-host layer + the `./testing` subpath; angular 2.1.3 ships proper
 * fesm2022 entries) — the former `vendor/` source aliases are gone.
 *
 *   - `globals: true` so the existing specs' bare `describe/it/expect` resolve.
 *   - `node` environment: the DEX specs are DOM-free (no TestBed rendering).
 *   - `setupFiles` → `src/test-setup.ts` loads the JIT compiler (the angular
 *     fesm ships partial-compilation output).
 *   - Angular/Ionic/ngneat/walletconnect ESM is inlined because Node's
 *     resolver rejects their directory imports; Vite handles them.
 */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.vitest.spec.ts'],
    deps: {
      inline: [/@angular/, /@ionic/, /@ngneat/, /@walletconnect/, /@hsuite/],
    },
    server: {
      deps: {
        inline: [/@angular/, /@ionic/, /@ngneat/, /@walletconnect/, /@hsuite/],
      },
    },
  },
});
