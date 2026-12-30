/**
 * Hex-private-key XRPL signer for the runtime auth path.
 *
 * `createXrplWeb3Signer(seed)` (the SDK's factory) only accepts a base58 family
 * seed (`s...`). But the HSuite wallet exports a raw 33-byte hex private key
 * (`00…` secp256k1 / `ED…` ed25519), and mnemonic-derived accounts have no
 * family seed at all — so an operator holding only a hex key could not run the
 * smart-app in trustless mode.
 *
 * The signing itself is the SDK's (`createXrplKeySigner`), so a hex key signs the
 * same purpose preimages a family seed does. This file only adapts the result to
 * the `Web3Signer` shape, so downstream code is agnostic to which factory
 * produced the signer.
 */
import { Wallet } from 'xrpl';
import { createXrplKeySigner, type Web3Signer } from '@hsuite/smart-engines-sdk';

/**
 * Build an xrpl `Wallet` from either a base58 family seed (`s...`) or a raw
 * 33-byte hex private key (`00…` secp256k1 / `ED…` ed25519).
 */
export function xrplWalletFromSecret(secret: string): Wallet {
  if (!secret) throw new Error('XRPL_SEED missing');
  if (secret.startsWith('s')) return Wallet.fromSeed(secret);
  if (!/^(00|ED|ed)[0-9a-fA-F]{64}$/.test(secret)) {
    throw new Error(
      'XRPL_SEED must be a family seed (s...) or a 33-byte hex private key (00…/ED…)',
    );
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

/**
 * Produce a {@link Web3Signer} from a hex private key — the same shape
 * `createXrplWeb3Signer` returns, so callers don't branch on the key format
 * beyond picking the factory.
 */
export function hexKeyXrplSigner(secret: string): Web3Signer {
  const wallet = xrplWalletFromSecret(secret);
  const { signPurpose } = createXrplKeySigner({ privateKey: wallet.privateKey, address: wallet.classicAddress });
  return {
    chain: 'xrpl',
    address: wallet.classicAddress,
    publicKey: wallet.publicKey,
    signPurpose,
    wallet,
  };
}
