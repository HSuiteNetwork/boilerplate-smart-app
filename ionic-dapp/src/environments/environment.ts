/**
 * Base environment defaults for the Ionic dApp.
 *
 * The dApp runs on http://localhost:8105 and connects to the PRODUCTION wallet
 * by default (same as the SDK's own DEFAULT_WALLET_URL). Only point walletUrl at
 * http://localhost:8100 when you are actively running a local wallet instance
 * (the hsuite-native-connect repo).
 */
export const environment = {
  production: false,
  walletUrl: 'https://wallet.hsuite.app',
  ledgerId: 'xrpl',
  networkId: 'xrpl:testnet',
  appName: 'Native Connect Boilerplate',
  appId: 'boilerplate',

  /**
   * Your smart-app backend. Every business call goes here; customer sign-in goes
   * to the host this backend reports in /api/health.
   */
  smartAppUrl: 'http://localhost:3005',
  
  /**
   * WalletConnect Project ID (required for WalletConnect v2)
   * Get one for free at: https://cloud.reown.com
   * 
   * IMPORTANT: This MUST be the SAME projectId as the wallet!
   * Without a valid projectId, only HSuite Native Connect will be available.
   */
  walletConnectProjectId: 'REPLACE_WITH_YOUR_REOWN_PROJECT_ID',
  
  /**
   * RPC configuration for HSuite Native Connect protocol.
   * 
   * rpcTargetWindowName: Must match the wallet's window name for proper window reuse.
   * rpcOrigins: List of allowed origins for RPC communication.
   */
  rpc: {
    /** Target window name for the wallet - must match wallet's rpcTargetWindowName */
    targetWindowName: 'hsuite-wallet',
    /** Allowed origins for RPC communication */
    allowedOrigins: ['http://localhost:8100', 'http://localhost:8105'],
  },
  
  /**
   * Nostr relay configuration for HSuite Channel protocol (hsc:).
   * Used for dApp-wallet communication with Nostr-first signaling and P2P upgrade.
   * 
   * Each session uses its unique sessionId as the Nostr channel,
   * ensuring proper isolation between different dApp-wallet pairs.
   */
  nostr: {
    relays: [
      'wss://nostr.hsuite.network',
    ],
  },
  
  /**
   * Logging configuration
   * Controls SDK logging verbosity
   */
  logging: {
    environment: 'development' as const,
    minLevel: 'debug' as const,
    enableConsole: true,
  },
};

/*
 * For easier debugging in development mode, you can import the following file
 * to ignore zone related error stack frames such as `zone.run`, `zoneDelegate.invokeTask`.
 *
 * This import should be commented out in production mode because it will have a negative impact
 * on performance if an error is thrown.
 */
// import 'zone.js/plugins/zone-error';  // Included with Angular CLI.
