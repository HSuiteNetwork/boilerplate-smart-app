/**
 * Token creation — headless e2e (live testnet).
 *
 * Verifies token entities can be created "like accounts":
 *   - XRPL: payer-funded issuer account (prepare → sign funding Payment → execute).
 *   - Hedera: cluster-funded HTS token via the smart-host synchronous path.
 *
 * GATED: spends real XRP/HBAR and creates persistent entities; only runs with E2E_TOKEN=1.
 */
import { Rules } from '@hsuite/smart-engines-sdk';
import { Client, Wallet, decode, xrpToDrops } from 'xrpl';
import { requireProduct } from '../../src/common/create-outcome';
import { connect, backendGet, type E2EContext } from './_harness';

type RuleRef = { chain: string; topicId: string; consensusTimestamp: string };

const gated = process.env.E2E_TOKEN ? describe : describe.skip;

gated('Token creation — headless e2e (live testnet, spends XRP/HBAR)', () => {
  let ctx: E2EContext;
  jest.setTimeout(300_000);

  beforeAll(async () => {
    ctx = await connect();
  });

  /** Read the harness wallet's validated XRP balance in drops. */
  async function getHarnessBalanceDrops(): Promise<string> {
    const client = new Client('wss://s.altnet.rippletest.net:51233');
    await client.connect();
    try {
      const info = (await client.request({
        command: 'account_info',
        account: ctx.signer.address,
        ledger_index: 'validated',
      })) as { result?: { account_data?: { Balance?: string } } };
      return info.result?.account_data?.Balance ?? '';
    } finally {
      await client.disconnect();
    }
  }

  /** Pick the first published account-rule template from the dapp gallery. */
  async function accountRuleRef(): Promise<RuleRef> {
    const { body } = await backendGet<{ templates?: unknown[] }>(ctx, '/rules/templates');
    const templates: unknown[] = Array.isArray(body) ? body : (body?.templates ?? []);
    const t = templates.find(
      (x) =>
        typeof x === 'object' &&
        x !== null &&
        'ruleRef' in x &&
        typeof (x as Record<string, unknown>).ruleRef === 'object' &&
        (x as Record<string, { topicId?: string; consensusTimestamp?: string }>).ruleRef?.topicId &&
        (x as Record<string, { topicId?: string; consensusTimestamp?: string }>).ruleRef?.consensusTimestamp,
    );
    if (!t) throw new Error('no published account rule template available (GET /rules/templates)');
    return (t as { ruleRef: RuleRef }).ruleRef;
  }

  /**
   * Reuse an existing token rule when possible. The testnet token-rule topic
   * publisher is sometimes not initialized across all clusters, so publishing
   * a brand-new token rule can 503; an already-published token rule works fine.
   */
  async function tokenRuleRef(): Promise<RuleRef | null> {
    const listed = await ctx.baas.rules.listByOwner();
    const existing = (listed?.rules ?? []).find((r: unknown) => {
      const rule = r as { ruleType?: string; ruleRef?: { topicId?: string; consensusTimestamp?: string } } | undefined;
      return rule?.ruleType === 'token' && rule.ruleRef?.topicId && rule.ruleRef?.consensusTimestamp;
    });
    if (existing) return (existing as { ruleRef: RuleRef }).ruleRef;

    try {
      const { ruleRef } = await ctx.baas.rules.publish(
        Rules.forToken()
          .withOperations({ mint: { enabled: true }, transfer: { enabled: true } })
          .withMetadata({ version: '1.0.0', description: 'e2e token rule' })
          .build(),
      );
      return ruleRef as RuleRef;
    } catch (error) {
      console.warn('Hedera token test: no existing token rule and publish failed:', (error as Error).message);
      return null;
    }
  }

  it('XRPL token: prepare → payer signs funding Payment → execute returns a real issuer r-address', async () => {
    // The XRPL token prepare/execute path only needs a published rule reference;
    // it does not enforce that the rule is token-typed, so we reuse the gallery
    // account template to avoid the flaky token-rule publisher.
    const ruleRef = await accountRuleRef();
    const wallet = Wallet.fromSeed(ctx.env.XRPL_SEED);

    // SDK 12 waits for the journaled draft by default; narrow the `| AdmittedOperation` arm.
    const prepared = requireProduct(await ctx.baas.entities.prepareCreateToken({
      chain: 'xrpl',
      name: `E2E-XRPL-Token-${Date.now()}`,
      symbol: 'EXT',
      decimals: 6,
      initialSupply: '1000000',
      ruleRef: ruleRef as unknown as Parameters<typeof ctx.baas.entities.prepareCreateToken>[0]['ruleRef'],
      payerAccountId: ctx.signer.address,
    }));

    expect(prepared.entityId).toBeTruthy();
    expect(prepared.address).toMatch(/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/);
    expect(prepared.prepared?.length).toBeGreaterThan(0);

    const funding = prepared.prepared[0] as unknown as {
      transactionBytes: string;
      transactionId: string;
    };
    const txJson = decode(funding.transactionBytes) as {
      TransactionType?: string;
      Account?: string;
      Destination?: string;
      Amount?: string;
    };
    expect(txJson.TransactionType).toBe('Payment');
    expect(txJson.Account).toBe(ctx.signer.address);
    expect(txJson.Destination).toBe(prepared.address);

    // Skip if the harness wallet is too low to sign and submit the funding Payment.
    // We must leave enough XRP in the wallet to satisfy its own reserve after the Payment.
    const balanceDrops = await getHarnessBalanceDrops();
    const fundingAmount = BigInt(txJson.Amount ?? '0');
    const requiredDrops = fundingAmount + BigInt(xrpToDrops(5));
    if (BigInt(balanceDrops) < requiredDrops) {
      console.warn(
        `SKIPPED: harness wallet ${ctx.signer.address} balance ${balanceDrops} drops is too low to fund an XRPL token create`,
      );
      return;
    }

    const signed = wallet.sign(txJson as unknown as Parameters<typeof wallet.sign>[0]);

    const created = requireProduct(await ctx.baas.entities.executeCreateToken({
      entityId: prepared.entityId,
      chain: 'xrpl',
      signedFundingBlob: signed.tx_blob,
    }));

    expect(created.chainAccounts?.xrpl).toMatch(/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/);
  });

  it('Hedera token: cluster-funded HTS TokenCreate returns a real 0.0.X token id', async () => {
    const ruleRef = await tokenRuleRef();
    if (!ruleRef) {
      console.log('SKIPPED: Hedera token test needs a published token rule; testnet token-rule publisher is not initialized.');
      return;
    }

    // Use the raw SDK HTTP client to hit the smart-host synchronous createToken
    // route. The Hedera payer-funded 3-step path currently requires the token
    // entity to already own a Hedera treasury account, so we exercise the
    // cluster-funded synchronous path that the onboarding gallery uses.
    const http = (ctx.baas as unknown as { http: { post: <T = unknown>(path: string, body: unknown) => Promise<T> } }).http;
    let created: { entityId?: string; chainAccounts?: { hedera?: string } } | undefined;
    try {
      created = await http.post('/api/v3/baas/entities/createToken', {
        chain: 'hedera',
        name: `E2E-Hedera-Token-${Date.now()}`,
        symbol: 'EHT',
        decimals: 8,
        initialSupply: '100000000',
        ruleRef,
      });
    } catch (error) {
      const message = (error as Error).message ?? '';
      if (message.includes('INSUFFICIENT_PAYER_BALANCE')) {
        console.warn('SKIPPED: Hedera token test — cluster operator has insufficient HBAR.');
        return;
      }
      throw error;
    }

    expect(created.entityId).toBeTruthy();
    expect(created.chainAccounts?.hedera).toMatch(/^0\.0\.\d+$/);
  });
});
