/**
 * E2E test environment — uses a local Nostr relay (memorelay on :7777)
 * instead of the production relay to avoid rate limiting and enable
 * reliable, deterministic signing tests.
 *
 * Start relay: npx memorelay --port 7777
 * Start dApp:  ng serve --port 8105 --configuration=e2e
 */
export const environment = {
  production: false,
  walletUrl: 'http://localhost:8100',
  ledgerId: 'xrpl',
  networkId: 'xrpl:testnet',
  appName: 'Native Connect Boilerplate',
  appId: 'boilerplate',

  /** Your smart-app backend (sign-in goes to the host its /api/health reports). */
  smartAppUrl: 'http://localhost:3005',

  walletConnectProjectId: 'REPLACE_WITH_YOUR_REOWN_PROJECT_ID',

  rpc: {
    targetWindowName: 'hsuite-wallet',
    allowedOrigins: ['http://localhost:8100', 'http://localhost:8101'],
  },

  /**
   * LOCAL relay for E2E — no rate limiting, no authentication, in-memory only.
   * The wallet reads the relay URL from the hsc:connect invite, so it
   * automatically connects to the same local relay.
   */
  nostr: {
    relays: ['ws://localhost:7777'],
  },

  logging: {
    environment: 'development' as const,
    minLevel: 'debug' as const,
    enableConsole: true,
  },
};
