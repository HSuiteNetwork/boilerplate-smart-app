/**
 * E2E jest config — runs the live-testnet specs under test/e2e/ ONLY.
 *
 * Reuses the unit config's transforms (ts-jest + babel for the SDK's ESM deps,
 * plus the transformIgnorePatterns whitelist for xrpl/@noble/@xrplf), but points
 * `roots` at test/e2e/ and only matches `*.e2e.spec.ts`, so the offline unit
 * suite (`npm test`) never hits the network and these never run by accident.
 *
 * Run: `npm run test:e2e`  (needs network + the testnet cluster up).
 */
const base = require('./jest.config.js');

/** @type {import('jest').Config} */
module.exports = {
  ...base,
  roots: ['<rootDir>/test/e2e'],
  testMatch: ['**/*.e2e.spec.ts'],
  // Live network: generous per-test timeout; serialize to keep cluster load sane.
  testTimeout: 120000,
};
