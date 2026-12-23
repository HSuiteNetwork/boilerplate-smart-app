/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { platformBrowserDynamic } from '@angular/platform-browser-dynamic';
import { configureLogger, getLogger, installConsoleInterceptor } from '@hsuite/native-connect-sdk';

import { AppModule } from './app/app.module';
import { environment } from './environments/environment';

/**
 * Configure SDK logger based on environment settings.
 * The dApp demonstrates SDK usage with appropriate logging levels.
 *
 * Also installs console interceptor to filter WalletConnect SDK noise
 * (e.g., "No matching key" errors from IndexedDB race conditions).
 */
configureLogger({
  environment: environment.logging.environment,
  minLevel: environment.logging.minLevel,
  enableConsole: environment.logging.enableConsole,
  scopeLevels: (
    environment.logging as { scopeLevels?: Record<string, 'debug' | 'info' | 'warn' | 'error'> }
  ).scopeLevels,
});

// Install console interceptor to filter WalletConnect SDK noise
installConsoleInterceptor();

const logger = getLogger().scoped?.('Bootstrap') ?? getLogger();

logger.info('HSuite dApp starting', {
  production: environment.production,
  logLevel: environment.logging.minLevel,
});

/**
 * Refuse to boot a production build whose environment still carries
 * `REPLACE_BEFORE_DEPLOY:*` sentinel values.
 *
 * `environment.prod.ts` (copied from the committed
 * `environment.prod.example.ts` template) ships hard-fail placeholders for
 * the two deployment-specific keys (walletConnectProjectId, smartAppUrl).
 * A real deployment MUST overwrite them — typically via
 * `angular.json` `fileReplacements` to a per-environment file, or by
 * editing this file in the CI image. Booting with sentinels would silently
 * ship a localhost backend URL or the shared sample WalletConnect project
 * id.
 */
function assertNoSentinels(): void {
  const sentinelPrefix = 'REPLACE_BEFORE_DEPLOY:';
  const checked = {
    walletConnectProjectId: environment.walletConnectProjectId,
    smartAppUrl: (environment as { smartAppUrl?: string }).smartAppUrl,
  };
  const offenders = Object.entries(checked)
    .filter(([, v]) => typeof v === 'string' && v.startsWith(sentinelPrefix))
    .map(([k]) => k);
  if (offenders.length > 0) {
    const msg =
      `Refusing to bootstrap: environment still has ${sentinelPrefix} sentinel values for ` +
      `[${offenders.join(', ')}]. Copy src/environments/environment.prod.example.ts to ` +
      `environment.prod.ts and fill your real per-deployment config before running ` +
      `\`ng build\` for production.`;
    document.body.innerHTML =
      `<pre style="color:#ff4545;padding:24px;font-family:monospace;white-space:pre-wrap">${msg}</pre>`;
    throw new Error(msg);
  }
}

if (environment.production) {
  assertNoSentinels();
}

platformBrowserDynamic()
  .bootstrapModule(AppModule)
  .catch((err) => logger.error('Failed to bootstrap application', { err }));
