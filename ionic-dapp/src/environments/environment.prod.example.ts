/**
 * Production defaults for the Ionic dApp.
 *
 * IMPORTANT — the values below are **sentinel placeholders**. Before
 * deploying a production build, copy this file to `environment.prod.ts`
 * (gitignored) and replace every `REPLACE_BEFORE_DEPLOY:*` value with your
 * real per-deployment configuration:
 *
 *   - `walletConnectProjectId`  — your WalletConnect v2 project id
 *                                  (https://cloud.walletconnect.com).
 *                                  Must be the SAME id the wallet uses.
 *   - `smartAppUrl`             — public base URL of your `smart-app/`
 *                                  backend (e.g. `https://api.example/api`).
 *                                  Sign-in goes to the host its /api/health reports.
 *
 * `main.ts` asserts none of these still carry the `REPLACE_BEFORE_DEPLOY:`
 * prefix before bootstrapping — a sentinel build will refuse to start with a
 * clear error in the console rather than silently shipping a localhost
 * backend URL or the shared sample WalletConnect project id.
 *
 * Production configuration with reduced logging verbosity.
 */
export const environment = {
  production: true,
  walletUrl: 'https://wallet.hsuite.app',
  ledgerId: 'hedera',
  networkId: 'hedera:testnet',
  appName: 'Native Connect Boilerplate',
  appId: 'boilerplate',
  // Login "behind the curtain" walkthrough (see environment.ts).

  /** Your smart-app backend (sign-in goes to the host its /api/health reports). */
  smartAppUrl: 'REPLACE_BEFORE_DEPLOY:smartAppUrl',

  /**
   * WalletConnect Project ID (required for WalletConnect v2)
   * Get one for free at: https://cloud.walletconnect.com
   *
   * Without a valid projectId, only HSuite Native Connect will be available.
   */
  walletConnectProjectId: 'REPLACE_BEFORE_DEPLOY:walletConnectProjectId',

  /**
   * Logging configuration - production mode
   * Only warnings and errors in production to reduce noise.
   * Scope-level overrides suppress verbose SDK modules.
   */
  logging: {
    environment: 'production' as const,
    minLevel: 'warn' as const,
    enableConsole: true,
    scopeLevels: {
      WalletConnect: 'error',
      WalletConnectV2Provider: 'error',
      HsuiteNativeProvider: 'warn',
      HSuiteSessionManager: 'warn',
      UnifiedWalletService: 'warn',
    },
  },
};
