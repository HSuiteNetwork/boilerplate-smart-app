/**
 * Shared harness for the headless live-testnet e2e suite.
 *
 * One place that: loads `.env.local`, builds an XRPL web3-signer from the
 * smart-app's own wallet, authenticates an APP session (used by the SDK's
 * db/storage/entities/agents clients + direct host GETs) AND mints a CUSTOMER
 * session (used by the backend's guarded /functions, /baas/* routes).
 *
 * Also exposes chain-specific submission helpers so every e2e spec stays DRY.
 *
 * Required env:
 *   XRPL_SEED, APP_ID, SMART_HOST_URL, SMART_APP_URL
 *   HEDERA_ACCOUNT_ID, HEDERA_PRIVATE_KEY (for Hedera specs)
 *
 * No browser, no wallet clicks. Used by *.e2e.spec.ts under this folder.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { BaasClient, createXrplWeb3Signer } from '@hsuite/smart-engines-sdk';
import { Client as XrplClient, SubmittableTransaction, Wallet, decode } from 'xrpl';
import {
  Client as HederaClient,
  PrivateKey,
  Transaction,
  TransactionResponse,
} from '@hashgraph/sdk';

export function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  try {
    const text = readFileSync(join(__dirname, '..', '..', '.env.local'), 'utf-8');
    for (const line of text.split('\n')) {
      if (line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* fall back to process.env only */
  }
  return { ...env, ...process.env } as Record<string, string>;
}

export type E2EContext = {
  baas: BaasClient;
  signer: ReturnType<typeof createXrplWeb3Signer>;
  appToken: string;
  customerToken: string;
  hostUrl: string;
  smartAppUrl: string;
  appId: string;
  env: Record<string, string>;
};

/** Authenticate an app session + mint a customer session against the live cluster. */
export async function connect(): Promise<E2EContext> {
  const env = loadEnv();
  const seed = env.XRPL_SEED;
  const hostUrl = env.SMART_HOST_URL || 'https://gateway.testnet.hsuite.network';
  const appId = env.APP_ID || env.DEPLOYED_APP_ID;
  const smartAppUrl = env.SMART_APP_URL || 'http://localhost:3005';
  if (!seed) throw new Error('XRPL_SEED missing (set it in smart-app/.env.local)');
  if (!appId) throw new Error('APP_ID missing (set it in smart-app/.env.local)');

  // Family seed goes through the SDK factory; hex private keys (the HSuite
  // wallet export format) build the same signer shape via xrplWalletFromSecret.
  const signer = seed.startsWith('s') ? createXrplWeb3Signer(seed) : hexKeyXrplSigner(seed);
  const baas = new BaasClient({ hostUrl, appId, allowInsecure: false, pathPrefix: '' });

  // App session — drives the SDK db/storage/entities/agents clients.
  const appAuth = await baas.authenticate({
    chain: signer.chain,
    walletAddress: signer.address,
    publicKey: signer.publicKey,
    signFn: signer.signFn,
  });

  // Customer session — for the backend's guarded routes (/functions, /baas/*).
  const ch = (await baas.customerSession.challenge({ appId, chain: signer.chain, address: signer.address })) as
    | { challenge: string }
    | string;
  const challenge = typeof ch === 'string' ? ch : ch.challenge;
  const signature = await signer.signFn(challenge);
  const cs = await baas.customerSession.verify({
    appId,
    chain: signer.chain,
    address: signer.address,
    publicKey: signer.publicKey,
    signature,
    challenge,
  });

  return { baas, signer, appToken: appAuth.token, customerToken: cs.token, hostUrl, smartAppUrl, appId, env };
}

/** Authenticated GET against the cluster host (app bearer + customer session). */
export async function hostGet<T = unknown>(ctx: E2EContext, path: string): Promise<{ status: number; body: T }> {
  const r = await fetch(`${ctx.hostUrl}${path}`, {
    headers: { Authorization: `Bearer ${ctx.appToken}`, 'x-customer-session-token': ctx.customerToken },
  });
  const body = (await r.json().catch(() => ({}))) as T;
  return { status: r.status, body };
}

/** POST to the smart-app backend with the customer-session bearer (the dapp's path). */
export async function backendPost<T = unknown>(
  ctx: E2EContext,
  path: string,
  body: unknown,
): Promise<{ status: number; body: T }> {
  const r = await fetch(`${ctx.smartAppUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.customerToken}` },
    body: JSON.stringify(body),
  });
  const parsed = (await r.json().catch(() => ({}))) as T;
  return { status: r.status, body: parsed };
}

/** GET from the smart-app backend with the customer-session bearer. */
export async function backendGet<T = unknown>(ctx: E2EContext, path: string): Promise<{ status: number; body: T }> {
  const r = await fetch(`${ctx.smartAppUrl}${path}`, {
    headers: { Authorization: `Bearer ${ctx.customerToken}` },
  });
  const parsed = (await r.json().catch(() => ({}))) as T;
  return { status: r.status, body: parsed };
}

/** Poll `fn` until it returns truthy or the deadline passes. */
export async function pollUntil<T>(
  fn: () => Promise<T | null | undefined>,
  { timeoutMs, intervalMs }: { timeoutMs: number; intervalMs: number },
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

// ── XRPL chain helpers ───────────────────────────────────────────────────────

const XRPL_TESTNET_WS = 'wss://s.altnet.rippletest.net:51233';

/** Open a short-lived XRPL testnet client. */
export async function withXrplClient<T>(fn: (client: XrplClient) => Promise<T>): Promise<T> {
  const client = new XrplClient(XRPL_TESTNET_WS, { connectionTimeout: 15000 });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.disconnect();
  }
}

/** Read the validated XRP balance for an address, in drops. */
export async function getXrplBalanceDrops(address: string): Promise<string> {
  return withXrplClient(async (client) => {
    const info = (await client.request({
      command: 'account_info',
      account: address,
      ledger_index: 'validated',
    })) as { result?: { account_data?: { Balance?: string } } };
    return info.result?.account_data?.Balance ?? '';
  });
}

/** Submit a signed XRPL transaction blob and return the engine result. */
export async function submitXrplBlob(txBlob: string): Promise<{ engineResult: string }> {
  return withXrplClient(async (client) => {
    const submit = await client.submit(txBlob);
    return { engineResult: submit.result.engine_result ?? '' };
  });
}

/** Decode a hex XRPL transaction blob so a test can inspect/extend it. */
export function decodeXrplTx(txBlob: string): Record<string, unknown> {
  return decode(txBlob) as Record<string, unknown>;
}

/** Autofill Sequence / LastLedgerSequence / Fee against the live ledger. */
export async function autofillXrplTx(tx: Record<string, unknown>): Promise<Record<string, unknown>> {
  return withXrplClient(async (client) => {
    return (await client.autofill(tx as SubmittableTransaction)) as unknown as Record<string, unknown>;
  });
}

/** Build a harness XRPL wallet from env (convenience alias). */
export function xrplWallet(env: Record<string, string>): Wallet {
  return xrplWalletFromSecret(env.XRPL_SEED);
}

/**
 * Mirror of the SDK's createXrplWeb3Signer return shape, built from a raw
 * hex private key instead of a family seed. Same challenge encoding
 * (utf-8 → hex) and ripple-keypairs signature as the SDK factory.
 */
export function hexKeyXrplSigner(secret: string): ReturnType<typeof createXrplWeb3Signer> {
  const wallet = xrplWalletFromSecret(secret);
  const { sign: rippleSign } = require('ripple-keypairs') as typeof import('ripple-keypairs');
  return {
    chain: 'xrpl',
    address: wallet.classicAddress,
    publicKey: wallet.publicKey,
    signFn: (challenge: string) =>
      rippleSign(Buffer.from(challenge, 'utf-8').toString('hex').toUpperCase(), wallet.privateKey),
    wallet,
  } as ReturnType<typeof createXrplWeb3Signer>;
}

/**
 * Accept `XRPL_SEED` as either a base58 family seed (`s...`) or a raw
 * 33-byte hex private key (`00…` secp256k1 / `ED…` ed25519 marker) —
 * the HSuite wallet exports the latter, and mnemonic-derived accounts
 * have no family seed at all, so hex must work for operators.
 */
export function xrplWalletFromSecret(secret: string): Wallet {
  if (!secret) throw new Error('XRPL_SEED missing (set it in smart-app/.env.local)');
  if (secret.startsWith('s')) return Wallet.fromSeed(secret);
  if (!/^(00|ED|ed)[0-9a-fA-F]{64}$/.test(secret)) {
    throw new Error('XRPL_SEED must be a family seed (s...) or a 33-byte hex private key (00…/ED…)');
  }
  const privateKey = secret.toUpperCase();
  const raw = privateKey.slice(2);
  let publicKey: string;
  if (privateKey.startsWith('ED')) {
    const { ed25519 } = require('@noble/curves/ed25519') as typeof import('@noble/curves/ed25519');
    publicKey = 'ED' + Buffer.from(ed25519.getPublicKey(raw)).toString('hex').toUpperCase();
  } else {
    const { secp256k1 } = require('@noble/curves/secp256k1') as typeof import('@noble/curves/secp256k1');
    publicKey = Buffer.from(secp256k1.getPublicKey(raw, true)).toString('hex').toUpperCase();
  }
  return new Wallet(publicKey, privateKey);
}

// ── Hedera chain helpers ─────────────────────────────────────────────────────

/** Build a Hedera private key from `HEDERA_PRIVATE_KEY` (DER or hex). */
export function hederaPrivateKey(env: Record<string, string>): PrivateKey {
  const key = env.HEDERA_PRIVATE_KEY;
  if (!key) throw new Error('HEDERA_PRIVATE_KEY missing (set it in smart-app/.env.local)');
  return PrivateKey.fromStringDer(key);
}

/** The DER-encoded public key of the configured Hedera owner key. */
export function hederaPublicKey(env: Record<string, string>): string {
  return hederaPrivateKey(env).publicKey.toStringDer();
}

/** Build a configured Hedera testnet client using `HEDERA_ACCOUNT_ID` + `HEDERA_PRIVATE_KEY`. */
export function hederaClient(env: Record<string, string>): HederaClient {
  const accountId = env.HEDERA_ACCOUNT_ID;
  if (!accountId) throw new Error('HEDERA_ACCOUNT_ID missing (set it in smart-app/.env.local)');
  return HederaClient.forTestnet().setOperator(accountId, hederaPrivateKey(env));
}

/** Submit signed Hedera transaction bytes (base64) and wait for a receipt. */
export async function submitHederaTx(
  env: Record<string, string>,
  signedTransactionBytes: string,
): Promise<{ status: string; response: TransactionResponse }> {
  void env; // kept for signature stability; submit uses a NO-OPERATOR client
  // Submit the already fully-signed tx WITHOUT an operator, so the SDK does not
  // auto-add the operator's signature — which would mask an invalid threshold
  // signature set (the partial-mode INVALID_SIGNATURE bug). Mirrors the dapp,
  // which submits the executed bytes as-is without re-signing.
  const client = HederaClient.forTestnet();
  const tx = Transaction.fromBytes(Buffer.from(signedTransactionBytes, 'base64'));
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  return { status: receipt.status.toString(), response };
}

/** Sign Hedera transaction bytes (base64) with the configured owner key and re-encode as base64. */
export async function signHederaTx(
  env: Record<string, string>,
  transactionBytes: string,
): Promise<string> {
  const tx = Transaction.fromBytes(Buffer.from(transactionBytes, 'base64'));
  await tx.sign(hederaPrivateKey(env));
  return Buffer.from(tx.toBytes()).toString('base64');
}
