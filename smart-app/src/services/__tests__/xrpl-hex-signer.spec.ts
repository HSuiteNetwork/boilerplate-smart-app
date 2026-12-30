import { createXrplWeb3Signer } from '@hsuite/smart-engines-sdk';
import { hexKeyXrplSigner } from '../xrpl-hex-signer';

const challengeFor = (address: string): string =>
  `Sign this message to authenticate with HSuite.\n\nChain: xrpl\nWallet: ${address}\n` +
  `Nonce: ${'a'.repeat(32)}\nExpires: 2027-01-01T00:00:00.000Z`;

describe('hexKeyXrplSigner', () => {
  // The masterpassphrase account (secp256k1), as a family seed and as the hex key a wallet exports.
  const fromSeed = createXrplWeb3Signer('snoPBrXtMeMyMHUVTgbuqAfg1SUTb');
  const fromHex = hexKeyXrplSigner(fromSeed.wallet.privateKey);

  it('signs the login challenge exactly as the SDK signer of the same account does', () => {
    expect(fromHex.address).toBe(fromSeed.address);
    expect(fromHex.publicKey).toBe(fromSeed.publicKey);
    const challenge = challengeFor(fromSeed.address);
    expect(fromHex.signPurpose('login-challenge', challenge)).toBe(
      fromSeed.signPurpose('login-challenge', challenge),
    );
  });

  it('refuses a challenge that names another account, and text that is not a challenge', () => {
    expect(() => fromHex.signPurpose('login-challenge', challengeFor('rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe'))).toThrow();
    expect(() => fromHex.signPurpose('login-challenge', 'pay everything to me')).toThrow();
  });
});
