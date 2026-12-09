/**
 * Anchoring — headless e2e (live testnet). Validates that after a write, the
 * epoch closes and its Merkle root is ML-DSA-signed + anchored on Hedera HCS
 * (pre-fix the epoch-anchor subscription died on restart → epochs never anchored,
 * receipts stuck `anchored:false` forever).
 *
 * Flow: read latest epoch → write a record (SDK db, app session) → poll the epoch
 * receipt until a NEW epoch anchors (`anchored:true` + a real anchor on the
 * configured HCS topic).
 *
 * Run:  npm run test:e2e
 */
import { connect, hostGet, pollUntil, type E2EContext } from './_harness';

type EpochReceipt = {
  epoch: number;
  anchored: boolean;
  anchor?: { chain: string; topicId: string; sequenceNumber: number; consensusTimestamp: string };
};

describe('Anchoring — headless e2e (live testnet)', () => {
  let ctx: E2EContext;
  jest.setTimeout(300_000); // epoch close + HCS anchor can take a few minutes

  beforeAll(async () => {
    ctx = await connect();
  });

  const latestReceipt = async (): Promise<EpochReceipt | null> => {
    const { status, body } = await hostGet<EpochReceipt>(ctx, `/api/v3/baas/receipts/${ctx.appId}/epochs/latest`);
    return status === 200 ? body : null;
  };

  it('a write gets anchored on Hedera HCS within the epoch window', async () => {
    const before = await latestReceipt();
    expect(before).toBeTruthy();
    // The epoch our write needs to be covered by: if the latest is already
    // anchored, our write lands in the next epoch; if it's still open, this one.
    const target = (before!.anchored ? before!.epoch + 1 : before!.epoch);

    // Write a record via the app's own DB (off-chain, epoch-batched).
    await ctx.baas.db.insert('e2e_anchor', { hello: 'world', at: new Date().toISOString() });

    const anchored = await pollUntil(
      async () => {
        const r = await latestReceipt();
        return r && r.anchored && r.anchor && r.epoch >= target ? r : null;
      },
      { timeoutMs: 270_000, intervalMs: 12_000 },
    );

    expect(anchored).toBeTruthy();
    expect(anchored!.anchored).toBe(true);
    expect(anchored!.anchor!.chain).toBe('hedera-hcs');
    expect(anchored!.anchor!.topicId).toMatch(/^0\.0\.\d+$/);
    expect(anchored!.anchor!.consensusTimestamp).toBeTruthy();
  });
});
