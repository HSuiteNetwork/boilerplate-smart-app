import { Rules, type AccountValidatorRules } from '@hsuite/smart-engines-sdk';
import { SupportedChain } from '../../common/interfaces/chain-support.interface';

export type AccountTemplateId =
  | 'autonomous-treasury'
  | 'vesting-schedule'
  | 'guarded-account'
  | 'compliance-vault';

export interface AccountTemplateDef {
  id: AccountTemplateId;
  label: string;
  emoji: string;
  /**
   * One-sentence plain-English description shown in the Rules gallery, named
   * for the caller's native token (e.g. "100 XRP" vs "100 HBAR").
   */
  summary: (chain: SupportedChain) => string;
  /**
   * Actions the Operate tab should let the user test, with example inputs.
   * Labels reference the caller's native token where they name an asset.
   */
  testActions: (chain: SupportedChain) => { action: string; label: string; context: Record<string, unknown> }[];
  build: (chain: SupportedChain) => AccountValidatorRules;
}

/**
 * Two fixed demo recipients so the Compliance Vault has a deterministic
 * ACCEPT target in the Operate tab. The first is the smart-app's
 * own funding wallet; the second is a stable testnet sink. The Operate
 * "stranger" REJECT case uses any other address.
 */
const DEMO_ALLOWLIST = [
  'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
  'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe',
];

/**
 * Two fixed "flagged" recipients so the Guarded Account has a deterministic
 * deny-list REJECT target in the Operate tab. These are placeholder demo
 * addresses — a real deny-list would be sourced from a sanctions/abuse feed.
 * Any address NOT on this list is allowed (subject to the amount band).
 */
const DEMO_BLOCKLIST = [
  'rSanctioned00000000000000000000000',
  'rKnownScam0000000000000000000000000',
];

/**
 * Native-token name for the caller's ledger. Account rules carry NO structured
 * `chain` field (the SDK's AccountValidatorRulesSchema is `.strict()`), so the
 * ledger is expressed purely as human-readable text + metadata tags. XRPL's
 * native asset is XRP; Hedera's is HBAR. Everything else falls back to XRP
 * (the canonical house ledger).
 */
function nativeTokenOf(chain: SupportedChain): string {
  return chain === SupportedChain.HEDERA ? 'HBAR' : 'XRP';
}

/** Number of decimal places for the chain's native token (smallest on-chain unit exponent). */
function nativeTokenDecimals(chain: SupportedChain): number {
  return chain === SupportedChain.HEDERA ? 8 : 6;
}

/**
 * Convert a human-readable native-token amount into the chain's smallest on-chain unit.
 *   XRPL: 1 XRP  -> 1_000_000 drops
 *   Hedera: 1 HBAR -> 100_000_000 tinybars
 * The canonical rule evaluator is unit-naïve and compares ClassifiedOp.amount
 * (always the chain's native smallest unit) against rule limits verbatim.
 */
function toNativeUnit(chain: SupportedChain, humanAmount: string): string {
  const decimals = nativeTokenDecimals(chain);
  const [whole = '0', frac = ''] = humanAmount.split('.');
  const fracPadded = (frac + '0'.repeat(decimals)).slice(0, decimals);
  const factor = BigInt(10 ** decimals);
  return (BigInt(whole) * factor + BigInt(fracPadded)).toString();
}

/** Unlock 24h from build time — far enough out that the "before unlock" REJECT demo is reliable. */
function unlockIso(): string {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Tags every account-rule template carries so the publish-reuse check (and the
 * front-end gallery) can recognise the enriched, native-token-named v4 rules.
 * Always includes the version marker, the ledger, and the native asset.
 *
 * The marker is bumped to `v4` for the rebalanced set (2 autonomous/full +
 * 2 co-signed/partial). Bumping it forces the gallery to re-publish fresh
 * rule bodies rather than reuse the older v3 rules already on the HCS topic.
 */
function baseTags(chain: SupportedChain, perTemplate: string): string[] {
  return ['showcase-template-v4', `chain:${chain}`, `asset:${nativeTokenOf(chain)}`, perTemplate];
}

// EXTENSION POINT — account-rule template gallery.
// Fork seam: append an AccountTemplateDef to this array to add a template to the
// Rules gallery. Add the new id to the `AccountTemplateId` union above, then give
// it `summary`/`testActions`/`build` (all chain-aware). `build` MUST carry
// `baseTags(chain, '<your-id>')` so the publish-reuse check can recognise it.
// No other file needs editing — the gallery service publishes whatever is here.
//
// ── The two security modes this set was designed to contrast ─────────────────
//   full    — the validator cluster signs on your behalf, with NO human
//             co-signature. The published rules are the ONLY gate between a
//             request and on-chain execution, so full-mode templates carry the
//             richest autonomous guardrails (velocity caps, unlock schedules).
//             This is the programmatic-treasury / autonomous-agent story.
//   partial — the owner MUST co-sign every operation; the rules are a SECOND
//             gate layered on top of a mandatory human signature. This is the
//             co-custody story (deny-lists, allow-lists, KYC, co-approval).
//
// ORDER IS LOAD-BEARING for the e2e: account.e2e.spec.ts picks the FIRST
// template of each securityMode via `.find()` and runs a real 2-XRP withdraw
// to an arbitrary address against it. So index 0 (first full) and the first
// partial MUST admit that withdraw — no whitelist / KYC / requiresApproval and
// an amount band that includes 2 XRP. The gated templates (vesting time-lock,
// compliance whitelist+KYC+approval) are placed AFTER the plain ones.
export const ACCOUNT_TEMPLATES: AccountTemplateDef[] = [
  {
    id: 'autonomous-treasury',
    label: 'Autonomous Treasury',
    emoji: '🤖',
    summary: (chain) => {
      const t = nativeTokenOf(chain);
      return `The cluster signs every payout itself — no co-signature. Anyone can be paid, but only within hard rate limits: 1–200 ${t}/transfer, 1,000/day, 5,000/week, 10,000/month, and at most one send every 5 minutes.`;
    },
    testActions: (chain) => {
      const t = nativeTokenOf(chain);
      return [
        { action: 'account.transfer', label: `Send 50 ${t} (within all caps, cluster-signed)`, context: { amount: '50' } },
        { action: 'account.transfer', label: `Send 500 ${t} (over the 200 per-tx cap)`, context: { amount: '500' } },
        { action: 'account.transfer', label: `Send 0.5 ${t} (below the 1 minimum)`, context: { amount: '0.5' } },
      ];
    },
    build: (chain) => {
      const t = nativeTokenOf(chain);
      return Rules.forAccount()
        .withSecurity('full')
        .withController('owner')
        .withOperations({
          transfer: {
            enabled: true,
            limits: {
              minPerTransaction: toNativeUnit(chain, '1'),
              maxPerTransaction: toNativeUnit(chain, '200'),
              dailyLimit: toNativeUnit(chain, '1000'),
              weeklyLimit: toNativeUnit(chain, '5000'),
              monthlyLimit: toNativeUnit(chain, '10000'),
              cooldownSeconds: 300,
            },
          },
        })
        .withMetadata({
          version: '3.0.0',
          description: `Autonomous Treasury — cluster signs on your behalf within a full velocity envelope: 1–200 ${t}/transfer, 1,000/day, 5,000/week, 10,000/month, 5-minute cooldown`,
          tags: baseTags(chain, 'autonomous-treasury'),
        })
        .build();
    },
  },
  {
    id: 'vesting-schedule',
    label: 'Vesting Schedule',
    emoji: '⏳',
    summary: (chain) => {
      const t = nativeTokenOf(chain);
      return `Locked until the cliff (+24h), then the cluster auto-releases up to 100 ${t}/day on your behalf — no co-signature — capped at 5,000 ${t} total. A vesting schedule enforced by the network, not a contract.`;
    },
    testActions: (chain) => {
      const t = nativeTokenOf(chain);
      // Only the "before the cliff" case: while locked, EVERY withdraw is
      // rejected for the same reason, so a second row would just repeat it.
      return [
        { action: 'account.transfer', label: `Withdraw 50 ${t} now (before the cliff)`, context: { amount: '50' } },
      ];
    },
    build: (chain) => {
      const t = nativeTokenOf(chain);
      return Rules.forAccount()
        .withSecurity('full')
        .withController('owner')
        .withTimeRange({ start: unlockIso(), end: 0 })
        .withOperations({
          transfer: {
            enabled: true,
            limits: {
              maxPerTransaction: toNativeUnit(chain, '100'),
              cooldownSeconds: 86400,
              totalLimit: toNativeUnit(chain, '5000'),
            },
          },
        })
        .withMetadata({
          version: '3.0.0',
          description: `Vesting Schedule — locked until +24h, then the cluster auto-releases ≤100 ${t}/day, 5,000 ${t} lifetime cap, no co-signature`,
          tags: baseTags(chain, 'vesting-schedule'),
        })
        .build();
    },
  },
  {
    id: 'guarded-account',
    label: 'Guarded Account',
    emoji: '🛡️',
    summary: (chain) => {
      const t = nativeTokenOf(chain);
      return `You co-sign every send, and the network refuses to co-sign one that breaks policy: flagged addresses are blocked, amounts must sit in a 1–500 ${t} band, and no more than 2,000 ${t}/day. Deny-list custody with a human in the loop.`;
    },
    testActions: (chain) => {
      const t = nativeTokenOf(chain);
      return [
        { action: 'account.transfer', label: `Send 100 ${t} to a normal address`, context: { amount: '100', recipient: DEMO_ALLOWLIST[0] } },
        { action: 'account.transfer', label: `Send 100 ${t} to a flagged address`, context: { amount: '100', recipient: DEMO_BLOCKLIST[0] } },
        { action: 'account.transfer', label: `Send 0.5 ${t} (below the 1 floor)`, context: { amount: '0.5' } },
      ];
    },
    build: (chain) => {
      const t = nativeTokenOf(chain);
      return Rules.forAccount()
        .withSecurity('partial')
        .withController('owner')
        .withOperations({
          transfer: {
            enabled: true,
            blacklist: DEMO_BLOCKLIST,
            blacklistEnabled: true,
            limits: {
              minPerTransaction: toNativeUnit(chain, '1'),
              maxPerTransaction: toNativeUnit(chain, '500'),
              dailyLimit: toNativeUnit(chain, '2000'),
            },
          },
        })
        .withMetadata({
          version: '3.0.0',
          description: `Guarded Account — owner co-signs; the network blocks flagged addresses and enforces a 1–500 ${t}/transfer band, 2,000 ${t}/day`,
          tags: baseTags(chain, 'guarded-account'),
        })
        .build();
    },
  },
  {
    id: 'compliance-vault',
    label: 'Compliance Vault',
    emoji: '🔐',
    summary: (chain) => {
      const t = nativeTokenOf(chain);
      return `Every withdrawal needs your co-signature AND must go to a pre-approved, KYC-verified recipient AND clear a co-approval check. Max 1,000 ${t}/transfer. Layered custody for regulated funds.`;
    },
    testActions: (chain) => {
      const t = nativeTokenOf(chain);
      return [
        { action: 'account.transfer', label: `Send 100 ${t} to an approved recipient`, context: { amount: '100', recipient: DEMO_ALLOWLIST[0] } },
        { action: 'account.transfer', label: `Send 100 ${t} to a stranger`, context: { amount: '100', recipient: 'rStranger0000000000000000000000000' } },
      ];
    },
    build: (chain) => {
      const t = nativeTokenOf(chain);
      return Rules.forAccount()
        .withSecurity('partial')
        .withController('owner')
        .withOperations({
          transfer: {
            enabled: true,
            whitelist: DEMO_ALLOWLIST,
            requiresKyc: true,
            requiresApproval: true,
            limits: { maxPerTransaction: toNativeUnit(chain, '1000') },
          },
        })
        .withMetadata({
          version: '3.0.0',
          description: `Compliance Vault — approved KYC-verified recipients only, owner co-signature + co-approval, max 1,000 ${t}/transfer`,
          tags: baseTags(chain, 'compliance-vault'),
        })
        .build();
    },
  },
];
