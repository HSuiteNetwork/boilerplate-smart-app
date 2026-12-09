#!/usr/bin/env node
/**
 * Top up the smart-app's XRPL treasury wallet from the official
 * XRPL Testnet faucet. Reads XRPL_ADDRESS from .env.local; falls back to
 * XRPL_ADDRESS env var or a CLI argument.
 *
 * Usage:
 *   node scripts/fund-treasury.js [rAddress]
 *   npm run fund-treasury
 */
const https = require('https');
const fs = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, '..', '.env.local');
const FAUCET_HOST = 'faucet.altnet.rippletest.net';
const FAUCET_PATH = '/accounts';

function loadEnvAddress() {
  if (!fs.existsSync(ENV_PATH)) return undefined;
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  const match = raw.match(/^XRPL_ADDRESS=(.+)$/m);
  return match?.[1]?.trim();
}

function fund(address) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ destination: address });
    const req = https.request(
      {
        hostname: FAUCET_HOST,
        path: FAUCET_PATH,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const json = JSON.parse(data);
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(json);
            } else {
              reject(new Error(`faucet returned ${res.statusCode}: ${data}`));
            }
          } catch (err) {
            reject(new Error(`faucet returned non-JSON (${res.statusCode}): ${data}`));
          }
        });
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  const address = process.argv[2] || loadEnvAddress() || process.env.XRPL_ADDRESS;
  if (!address) {
    console.error('Usage: node scripts/fund-treasury.js <xrpl-address>');
    console.error('Or set XRPL_ADDRESS in .env.local or environment.');
    process.exit(1);
  }

  console.log(`Requesting testnet XRP for ${address} from ${FAUCET_HOST}...`);
  const result = await fund(address);
  console.log('Faucet response:');
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
