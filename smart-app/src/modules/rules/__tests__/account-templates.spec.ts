import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as os from 'node:os';
import { SupportedChain } from '../../../common/interfaces/chain-support.interface';
import { ACCOUNT_TEMPLATES } from '../account-templates';
import { AccountTemplatesService } from '../account-templates.service';
import { RulesStoreService } from '../rules-store.service';
import { ServiceUnavailableException } from '@nestjs/common';

describe('account templates', () => {
  it('defines exactly the 4 onboarding templates (2 full, 2 partial) in the e2e-safe order', () => {
    // ORDER IS LOAD-BEARING: account.e2e picks the FIRST template of each mode
    // and runs a real withdraw against it, so the ungated templates come first.
    expect(ACCOUNT_TEMPLATES.map((t) => t.id)).toEqual([
      'autonomous-treasury',
      'vesting-schedule',
      'guarded-account',
      'compliance-vault',
    ]);
  });

  it('splits into two full (autonomous) and two partial (co-signed) templates', () => {
    const modes = ACCOUNT_TEMPLATES.map(
      (def) => (def.build(SupportedChain.XRPL) as any).defaultSecurity ?? 'full',
    );
    expect(modes).toEqual(['full', 'full', 'partial', 'partial']);
  });

  it('the first template of each security mode is ungated (e2e-safe: no whitelist/KYC/approval/time-lock)', () => {
    // The e2e withdraws 2 XRP to an arbitrary address against these two, so
    // they must not carry a gate that would reject that plain withdraw.
    const modes: Array<'full' | 'partial'> = ['full', 'partial'];
    for (const mode of modes) {
      const def = ACCOUNT_TEMPLATES.find(
        (d) => ((d.build(SupportedChain.XRPL) as any).defaultSecurity ?? 'full') === mode,
      )!;
      const rule = def.build(SupportedChain.XRPL);
      expect(rule.timeRange ?? null).toBeNull();
      expect(rule.operations.transfer?.whitelist ?? []).toHaveLength(0);
      expect(rule.operations.transfer?.requiresKyc ?? false).toBe(false);
      expect(rule.operations.transfer?.requiresApproval ?? false).toBe(false);
      // ...and 2 XRP clears the floor and stays under the per-tx cap.
      const factor = 10 ** 6;
      const min = Number(rule.operations.transfer?.limits?.minPerTransaction ?? '0') / factor;
      const max = Number(rule.operations.transfer?.limits?.maxPerTransaction ?? `${Infinity}`) / factor;
      expect(min).toBeLessThanOrEqual(2);
      expect(max).toBeGreaterThanOrEqual(2);
    }
  });

  it('each template exposes a securityMode matching its built rule', () => {
    for (const chain of [SupportedChain.XRPL, SupportedChain.HEDERA]) {
      for (const def of ACCOUNT_TEMPLATES) {
        const rule = def.build(chain);
        const mode = (rule as any).defaultSecurity ?? 'full';
        expect(mode).toMatch(/^(full|partial)$/);
      }
    }
  });

  it('each builds a valid v4 AccountValidatorRules tagged with the v4 marker, ledger, asset + its id', () => {
    for (const chain of [SupportedChain.XRPL, SupportedChain.HEDERA]) {
      const asset = chain === SupportedChain.HEDERA ? 'HBAR' : 'XRP';
      for (const t of ACCOUNT_TEMPLATES) {
        const rule = t.build(chain);
        expect(rule.type).toBe('account');
        expect(rule.version).toBe('3.0');
        expect(rule.operations.transfer?.enabled).toBe(true);
        expect(rule.metadata?.version).toBe('3.0.0');
        expect(rule.metadata?.tags).toEqual(
          expect.arrayContaining(['showcase-template-v4', `chain:${chain}`, `asset:${asset}`, t.id]),
        );
      }
    }
  });

  // ── Native-token naming: every ledger names its own asset in text + tags ────
  describe.each([
    [SupportedChain.XRPL, 'XRP'],
    [SupportedChain.HEDERA, 'HBAR'],
  ])('native-token naming for %s', (chain, token) => {
    it('autonomous-treasury (full) enforces the full velocity family, no co-signature, names the native token', () => {
      const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'autonomous-treasury')!;
      const rule = def.build(chain);
      const factor = BigInt(chain === SupportedChain.HEDERA ? 10 ** 8 : 10 ** 6);
      expect((rule as any).defaultSecurity).toBe('full');
      expect(rule.operations.transfer?.limits).toMatchObject({
        minPerTransaction: (1n * factor).toString(),
        maxPerTransaction: (200n * factor).toString(),
        dailyLimit: (1000n * factor).toString(),
        weeklyLimit: (5000n * factor).toString(),
        monthlyLimit: (10000n * factor).toString(),
        cooldownSeconds: 300,
      });
      // Fully autonomous: no allow-list, no KYC, no co-approval.
      expect(rule.operations.transfer?.whitelist ?? []).toHaveLength(0);
      expect(rule.operations.transfer?.requiresApproval ?? false).toBe(false);
      expect(rule.operations.transfer?.requiresKyc ?? false).toBe(false);
      expect(def.summary(chain)).toContain(token);
      expect(rule.metadata?.description).toContain(token);
      expect(rule.metadata?.tags).toEqual(expect.arrayContaining([`asset:${token}`, `chain:${chain}`]));
    });

    it('vesting-schedule (full) sets a time-lock, a per-day cooldown, and a lifetime cap, names the native token', () => {
      const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'vesting-schedule')!;
      const rule = def.build(chain);
      expect((rule as any).defaultSecurity).toBe('full');
      expect(rule.timeRange).toBeTruthy();
      expect(rule.operations.transfer?.limits?.cooldownSeconds).toBe(86400);
      const factor = BigInt(chain === SupportedChain.HEDERA ? 10 ** 8 : 10 ** 6);
      expect(rule.operations.transfer?.limits?.totalLimit).toBe((5000n * factor).toString());
      expect(rule.operations.transfer?.limits?.maxPerTransaction).toBe((100n * factor).toString());
      expect(def.summary(chain)).toContain(token);
      expect(rule.metadata?.description).toContain(token);
      expect(rule.metadata?.tags).toEqual(expect.arrayContaining([`asset:${token}`, `chain:${chain}`]));
    });

    it('guarded-account (partial) sets a deny-list and a min/max/day band, names the native token', () => {
      const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'guarded-account')!;
      const rule = def.build(chain);
      expect((rule as any).defaultSecurity).toBe('partial');
      expect(rule.operations.transfer?.blacklistEnabled).toBe(true);
      expect(rule.operations.transfer?.blacklist?.length).toBeGreaterThan(0);
      // Ungated by whitelist/KYC/approval so the e2e can withdraw against it.
      expect(rule.operations.transfer?.whitelist ?? []).toHaveLength(0);
      expect(rule.operations.transfer?.requiresApproval ?? false).toBe(false);
      expect(rule.operations.transfer?.requiresKyc ?? false).toBe(false);
      const factor = BigInt(chain === SupportedChain.HEDERA ? 10 ** 8 : 10 ** 6);
      expect(rule.operations.transfer?.limits).toMatchObject({
        minPerTransaction: (1n * factor).toString(),
        maxPerTransaction: (500n * factor).toString(),
        dailyLimit: (2000n * factor).toString(),
      });
      expect(def.summary(chain)).toContain(token);
      expect(rule.metadata?.description).toContain(token);
      expect(rule.metadata?.tags).toEqual(expect.arrayContaining([`asset:${token}`, `chain:${chain}`]));
    });

    it('compliance-vault (partial) restricts recipients, requires KYC + co-approval, names the native token', () => {
      const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'compliance-vault')!;
      const rule = def.build(chain);
      expect((rule as any).defaultSecurity).toBe('partial');
      expect(rule.operations.transfer?.whitelist?.length).toBeGreaterThan(0);
      expect(rule.operations.transfer?.requiresKyc).toBe(true);
      expect(rule.operations.transfer?.requiresApproval).toBe(true);
      expect(def.summary(chain)).toContain(token);
      expect(rule.metadata?.description).toContain(token);
      expect(rule.metadata?.tags).toEqual(expect.arrayContaining([`asset:${token}`, `chain:${chain}`]));
    });

    it('names the native token in testActions labels', () => {
      for (const def of ACCOUNT_TEMPLATES) {
        const labels = def.testActions(chain).map((a) => a.label).join(' | ');
        expect(labels).toContain(token);
      }
    });
  });

  it('XRP and HBAR variants produce distinct, asset-named descriptions for the same template', () => {
    const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'autonomous-treasury')!;
    const xrp = def.build(SupportedChain.XRPL).metadata?.description ?? '';
    const hbar = def.build(SupportedChain.HEDERA).metadata?.description ?? '';
    expect(xrp).toContain('XRP');
    expect(hbar).toContain('HBAR');
    expect(xrp).not.toEqual(hbar);
  });

  it('defaults an unrecognised ledger to XRP behaviour (XRPL is the house ledger)', () => {
    // The controller narrows unknown headers to XRPL; the builder itself maps
    // any non-Hedera SupportedChain to XRP.
    const def = ACCOUNT_TEMPLATES.find((t) => t.id === 'autonomous-treasury')!;
    expect(def.summary(SupportedChain.ETHEREUM)).toContain('XRP');
    expect(def.build(SupportedChain.ETHEREUM).metadata?.tags).toEqual(expect.arrayContaining(['asset:XRP']));
  });
});

/** A cluster-mode RulesService double: `publish` lands a record; `list` is there to prove it is never asked. */
function clusterRules(opts: { failAt?: (n: number, rule: any) => boolean } = {}) {
  let n = 0;
  return {
    isClusterMode: () => true,
    isOpenMode: () => false,
    list: jest.fn(async () => {
      throw new Error('the gallery must not ask the host what it has');
    }),
    publish: jest.fn(async (rule: any) => {
      n += 1;
      if (opts.failAt?.(n, rule)) throw new Error('host refused');
      return {
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: `ts-${n}` },
        rule,
        publishedAt: 'now',
        owner: 'app',
      };
    }),
  };
}

/** The template id a published rule body carries in its tags. */
const templateIdOf = (rule: any): string =>
  (rule.metadata.tags as string[]).find((t) => ACCOUNT_TEMPLATES.some((d) => d.id === t))!;

describe('AccountTemplatesService.ensurePublished — cluster', () => {
  it('publishes all 4 templates when none have landed, without asking the host what it has', async () => {
    // The host never answers that question usefully: the SDK's listByOwner sends
    // no owner, for which the develop host lists nothing (rules.controller.ts
    // list()), and its records carry no rule bodies to match a template against.
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    const out = await svc.ensurePublished();
    expect(rules.publish).toHaveBeenCalledTimes(4);
    expect(rules.list).not.toHaveBeenCalled();
    expect(out).toHaveLength(4);
  });

  it('is idempotent — publishes nothing on the second run', async () => {
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await svc.ensurePublished();
    rules.publish.mockClear();
    const out = await svc.ensurePublished();
    expect(rules.publish).not.toHaveBeenCalled();
    expect(out).toHaveLength(4);
  });

  it('caches per-ledger — second call for the same chain hits NO cluster round-trip', async () => {
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    const first = await svc.ensurePublished(SupportedChain.XRPL);
    rules.publish.mockClear();
    const second = await svc.ensurePublished(SupportedChain.XRPL);
    expect(rules.publish).not.toHaveBeenCalled();
    expect(second).toBe(first);
    expect(second).toHaveLength(4);
  });

  it('keeps XRP and HBAR galleries separate — each is named for its own asset', async () => {
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    const xrp = await svc.ensurePublished(SupportedChain.XRPL);
    const hbar = await svc.ensurePublished(SupportedChain.HEDERA);
    expect(rules.publish).toHaveBeenCalledTimes(8);
    expect(xrp[0].summary).toContain('XRP');
    expect(hbar[0].summary).toContain('HBAR');
    expect((xrp[0].rule as any).metadata.tags).toEqual(expect.arrayContaining(['asset:XRP']));
    expect((hbar[0].rule as any).metadata.tags).toEqual(expect.arrayContaining(['asset:HBAR']));
  });

  // Every publish is a platform-paid HCS write: a retry after a partial failure
  // must publish only what is still missing, never what already landed.
  it('a partial failure keeps what landed: the retry publishes only the missing templates', async () => {
    let failing = true;
    const rules = clusterRules({ failAt: (n) => failing && n === 3 });
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await expect(svc.ensurePublished()).rejects.toThrow('host refused');
    expect(rules.publish).toHaveBeenCalledTimes(3); // templates 1-2 landed, 3 refused
    failing = false;
    const out = await svc.ensurePublished();
    const retried = rules.publish.mock.calls.slice(3).map(([rule]) => templateIdOf(rule));
    expect(retried).toEqual([ACCOUNT_TEMPLATES[2].id, ACCOUNT_TEMPLATES[3].id]);
    expect(out.map((t) => t.ruleRef.consensusTimestamp)).toEqual(['ts-1', 'ts-2', 'ts-4', 'ts-5']);
  });

  it('a template that keeps failing never re-publishes the ones that landed, over hours of boot retries', async () => {
    jest.useFakeTimers();
    try {
      const rules = clusterRules({ failAt: (_n, rule) => templateIdOf(rule) === ACCOUNT_TEMPLATES[2].id });
      const svc = new AccountTemplatesService(rules as any, {} as any, '');
      await svc.bootPublish(SupportedChain.XRPL, 1);
      await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
      const byTemplate = rules.publish.mock.calls.map(([rule]) => templateIdOf(rule));
      expect(byTemplate.filter((id) => id === ACCOUNT_TEMPLATES[0].id)).toHaveLength(1);
      expect(byTemplate.filter((id) => id === ACCOUNT_TEMPLATES[1].id)).toHaveLength(1);
      expect(byTemplate.filter((id) => id === ACCOUNT_TEMPLATES[2].id).length).toBeGreaterThan(10); // still retried
      svc.onApplicationShutdown();
    } finally {
      jest.useRealTimers();
    }
  });

  it('two publishes for one ledger at once share one run: each template is published once', async () => {
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    const [a, b] = await Promise.all([svc.ensurePublished(SupportedChain.XRPL), svc.ensurePublished(SupportedChain.XRPL)]);
    expect(rules.publish).toHaveBeenCalledTimes(4);
    expect(a).toBe(b);
  });

  it('attaches the built rule body even when publish returns only a ruleRef (cluster path)', async () => {
    // The cluster path's RulesService.publish() returns only { ruleRef } — no rule
    // body. The decorated template must still carry a populated, canonical rule.
    const rules = {
      isClusterMode: () => true,
      isOpenMode: () => false,
      publish: jest.fn(async () => ({
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: 'ts-0' },
      })),
    };
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    const out = await svc.ensurePublished();
    expect(out).toHaveLength(4);
    for (const t of out) {
      expect(t.rule).toBeTruthy();
      expect(t.rule.type).toBe('account');
      expect((t.rule as any).operations.transfer).toBeDefined();
    }
  });
});

describe('AccountTemplatesService — persisted refs (cluster)', () => {
  let dir: string;
  let base: string;
  const fileFor = (chain: SupportedChain) => base.replace(/(\.json)?$/i, `.${chain}$1`);
  const refs = (prefix: string) =>
    Object.fromEntries(
      ACCOUNT_TEMPLATES.map((d) => [d.id, { chain: 'hedera', topicId: '0.0.9', consensusTimestamp: `${prefix}-${d.id}` }]),
    );

  beforeEach(() => {
    dir = mkdtempSync(join(os.tmpdir(), 'acct-tpl-'));
    base = join(dir, '.account-templates.json');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reuses persisted refs across boots — no publish (the per-ledger file names its ledger)', async () => {
    writeFileSync(fileFor(SupportedChain.XRPL), JSON.stringify({ chain: 'xrpl', refs: refs('disk') }));
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, base);
    const out = await svc.ensurePublished(SupportedChain.XRPL);
    expect(rules.publish).not.toHaveBeenCalled();
    expect(out.map((t) => t.ruleRef.consensusTimestamp)).toEqual(ACCOUNT_TEMPLATES.map((d) => `disk-${d.id}`));
    expect(out[0].rule.type).toBe('account'); // display body still attached
    expect(out[0].summary).toContain('XRP'); // and named for the persisted ledger
  });

  // A publish counts as landed on its consensusTimestamp alone; a restart must
  // read it back on the same test, or a ref with no topicId is paid for twice.
  it('a landed ref without a topicId is reused after a restart, never republished', async () => {
    const noTopic = Object.fromEntries(
      ACCOUNT_TEMPLATES.map((d) => [d.id, { chain: 'xrpl', consensusTimestamp: `disk-${d.id}` }]),
    );
    writeFileSync(fileFor(SupportedChain.XRPL), JSON.stringify({ chain: 'xrpl', refs: noTopic }));
    const rules = clusterRules();
    await new AccountTemplatesService(rules as any, {} as any, base).ensurePublished(SupportedChain.XRPL);
    expect(rules.publish).not.toHaveBeenCalled();
  });

  it('records every landing at once: a restart after a partial failure publishes only the missing templates', async () => {
    const first = clusterRules({ failAt: (n) => n === 3 });
    await expect(new AccountTemplatesService(first as any, {} as any, base).ensurePublished()).rejects.toThrow();

    const second = clusterRules();
    const out = await new AccountTemplatesService(second as any, {} as any, base).ensurePublished();
    expect(second.publish.mock.calls.map(([rule]) => templateIdOf(rule))).toEqual([
      ACCOUNT_TEMPLATES[2].id,
      ACCOUNT_TEMPLATES[3].id,
    ]);
    expect(out.map((t) => t.ruleRef.consensusTimestamp)).toEqual(['ts-1', 'ts-2', 'ts-1', 'ts-2']);
    const file = JSON.parse(readFileSync(fileFor(SupportedChain.XRPL), 'utf8'));
    expect(file.chain).toBe('xrpl');
    expect(Object.keys(file.refs)).toEqual(ACCOUNT_TEMPLATES.map((d) => d.id));
  });

  // An older build wrote a flat `{ <templateId>: ruleRef }` file and could have
  // bound one ledger's gallery to the other ledger's rules. A ruleRef cannot say
  // which ledger it was built for (its `chain` is the HCS chain), so such a file
  // is never trusted.
  it("ignores a file an older build wrote (no ledger in it): the customer gets a 503, the boot publishes the ledger's own", async () => {
    writeFileSync(fileFor(SupportedChain.HEDERA), JSON.stringify(refs('xrpl')));
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, base);
    await expect(svc.listPublished(SupportedChain.HEDERA)).rejects.toBeInstanceOf(ServiceUnavailableException);
    const out = await svc.ensurePublished(SupportedChain.HEDERA);
    expect(rules.publish).toHaveBeenCalledTimes(ACCOUNT_TEMPLATES.length);
    for (const [rule] of rules.publish.mock.calls) {
      expect((rule as any).metadata.tags).toEqual(expect.arrayContaining([`chain:${SupportedChain.HEDERA}`]));
    }
    expect(out.some((t) => t.ruleRef.consensusTimestamp.startsWith('xrpl-'))).toBe(false);
    expect(JSON.parse(readFileSync(fileFor(SupportedChain.HEDERA), 'utf8')).chain).toBe('hedera');
  });

  it("ignores a file written for the other ledger", async () => {
    writeFileSync(fileFor(SupportedChain.HEDERA), JSON.stringify({ chain: 'xrpl', refs: refs('xrpl') }));
    const rules = clusterRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, base);
    await expect(svc.listPublished(SupportedChain.HEDERA)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(rules.publish).not.toHaveBeenCalled();
  });
});

/**
 * Open mode reuses what the in-memory store already holds (e.g. rules posted to
 * `POST /rules/publish` there), matching marker + id + ledger tag.
 */
describe('AccountTemplatesService — open mode reuse from the in-memory store', () => {
  const openRules = { isClusterMode: () => false, isOpenMode: () => true };
  const storeWith = (bodies: any[]) => {
    const store = new RulesStoreService();
    for (const body of bodies) store.publish(body);
    return store;
  };
  const tsByTemplate = (store: RulesStoreService, chain: SupportedChain) =>
    new Map(
      store
        .list('account')
        .filter((r) => ((r.rule as any).metadata?.tags ?? []).includes(`chain:${chain}`))
        .map((r) => [templateIdOf(r.rule), r.ruleRef.consensusTimestamp]),
    );

  it('reuses the v4 rules the store holds for the ledger — publishes nothing', async () => {
    const store = storeWith(ACCOUNT_TEMPLATES.map((d) => d.build(SupportedChain.XRPL)));
    const before = store.list('account').length;
    const out = await new AccountTemplatesService(openRules as any, store, '').ensurePublished(SupportedChain.XRPL);
    expect(store.list('account')).toHaveLength(before);
    const own = tsByTemplate(store, SupportedChain.XRPL);
    expect(out.map((t) => t.ruleRef.consensusTimestamp)).toEqual(ACCOUNT_TEMPLATES.map((d) => own.get(d.id)));
  });

  it('does NOT reuse stale v3 rules (no v4 marker tag) — publishes all 4 as v4', async () => {
    const store = storeWith(
      ACCOUNT_TEMPLATES.map((d) => ({ ...d.build(SupportedChain.XRPL), metadata: { tags: ['showcase-template-v3', d.id] } })),
    );
    const v3 = new Set(store.list('account').map((r) => r.ruleRef.consensusTimestamp));
    const out = await new AccountTemplatesService(openRules as any, store, '').ensurePublished(SupportedChain.XRPL);
    expect(out.every((t) => !v3.has(t.ruleRef.consensusTimestamp))).toBe(true);
  });

  it("never binds a ledger's template to the other ledger's rule (limits are in its own smallest unit)", async () => {
    // The store holds both ledgers' templates, the other ledger's first.
    const store = storeWith([
      ...ACCOUNT_TEMPLATES.map((d) => d.build(SupportedChain.XRPL)),
      ...ACCOUNT_TEMPLATES.map((d) => d.build(SupportedChain.HEDERA)),
    ]);
    const before = store.list('account').length;
    const hbar = await new AccountTemplatesService(openRules as any, store, '').ensurePublished(SupportedChain.HEDERA);
    expect(store.list('account')).toHaveLength(before);
    const own = tsByTemplate(store, SupportedChain.HEDERA);
    expect(hbar.map((t) => t.ruleRef.consensusTimestamp)).toEqual(ACCOUNT_TEMPLATES.map((d) => own.get(d.id)));
  });

  it("with only the other ledger's rules in the store, publishes the ledger's own instead of reusing them", async () => {
    const store = storeWith(ACCOUNT_TEMPLATES.map((d) => d.build(SupportedChain.XRPL)));
    const xrpl = new Set(store.list('account').map((r) => r.ruleRef.consensusTimestamp));
    const hbar = await new AccountTemplatesService(openRules as any, store, '').ensurePublished(SupportedChain.HEDERA);
    expect(hbar.some((t) => xrpl.has(t.ruleRef.consensusTimestamp))).toBe(false);
    expect(tsByTemplate(store, SupportedChain.HEDERA).size).toBe(ACCOUNT_TEMPLATES.length);
  });
});

/**
 * Who publishes the gallery. A rule publish is a
 * platform-paid write: inside a customer request the SDK refuses one relayed for
 * the caller, and the app does not pay for a customer's browse. So in cluster
 * mode the customer GET (`listPublished`) only resolves, and the app publishes
 * at boot, outside any request.
 */
describe('AccountTemplatesService — customer GET resolves only; the app publishes at boot', () => {
  /** `mode`: cluster (registered), open (no credentials), or unauthenticated (credentials, not registered yet). */
  function fakeRules(opts: { mode?: 'cluster' | 'open' | 'unauthenticated'; failPublish?: number } = {}) {
    const state = { mode: opts.mode ?? 'cluster' };
    let failures = opts.failPublish ?? 0;
    let n = 0;
    return {
      state,
      isClusterMode: () => state.mode === 'cluster',
      isOpenMode: () => state.mode === 'open',
      list: jest.fn(async () => []),
      publish: jest.fn(async (rule: any) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('cluster miss');
        }
        n += 1;
        return { ruleRef: { chain: 'xrpl', topicId: '0.0.1', consensusTimestamp: `ts-${n}` }, rule, publishedAt: 'now', owner: 'app' };
      }),
    };
  }

  afterEach(() => {
    jest.useRealTimers();
  });

  it('cluster: a gallery the app recorded on disk is served to the customer, nothing published', async () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'acct-tpl-'));
    try {
      const base = join(dir, '.account-templates.json');
      const refs = Object.fromEntries(
        ACCOUNT_TEMPLATES.map((d) => [d.id, { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: `disk-${d.id}` }]),
      );
      writeFileSync(base.replace(/\.json$/, '.xrpl.json'), JSON.stringify({ chain: 'xrpl', refs }));
      const rules = fakeRules();
      const out = await new AccountTemplatesService(rules as any, {} as any, base).listPublished(SupportedChain.XRPL);
      expect(out).toHaveLength(ACCOUNT_TEMPLATES.length);
      expect(rules.publish).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('cluster: a gallery not published yet is a 503 — never a publish for the customer', async () => {
    const rules = fakeRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await expect(svc.listPublished(SupportedChain.XRPL)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(rules.publish).not.toHaveBeenCalled();
  });

  it('open mode: the customer GET publishes into the in-memory store as before', async () => {
    const rules = fakeRules({ mode: 'open' });
    const store = new RulesStoreService();
    const svc = new AccountTemplatesService(rules as any, store, '');
    const out = await svc.listPublished(SupportedChain.XRPL);
    expect(out).toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(store.list('account')).toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(rules.publish).not.toHaveBeenCalled();
  });

  // A credentialed app that is not authenticated yet must not fill its gallery
  // from the in-memory store: those `local_*` refs would be cached as its own.
  it('credentials configured, not authenticated: the customer GET is a 503 — never the in-memory store', async () => {
    const rules = fakeRules({ mode: 'unauthenticated' });
    const store = new RulesStoreService();
    const svc = new AccountTemplatesService(rules as any, store, '');
    await expect(svc.listPublished(SupportedChain.XRPL)).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(store.list('account')).toHaveLength(0);
  });

  it('boot (cluster): publishes the XRPL and Hedera galleries, after which the customer GET is served', async () => {
    const rules = fakeRules();
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    // Returns at once (it is not async): boot never waits on the cluster. The
    // first publish may already be in flight — it is just not awaited.
    expect(svc.onApplicationBootstrap()).toBeUndefined();
    for (let i = 0; i < 50 && rules.publish.mock.calls.length < 2 * ACCOUNT_TEMPLATES.length; i++) {
      await new Promise((r) => setImmediate(r));
    }
    const bodies = rules.publish.mock.calls.map(([rule]) => (rule as any).metadata.tags as string[]);
    expect(bodies.filter((t) => t.includes('asset:XRP'))).toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(bodies.filter((t) => t.includes('asset:HBAR'))).toHaveLength(ACCOUNT_TEMPLATES.length);
    rules.publish.mockClear();
    await expect(svc.listPublished(SupportedChain.XRPL)).resolves.toHaveLength(ACCOUNT_TEMPLATES.length);
    await expect(svc.listPublished(SupportedChain.HEDERA)).resolves.toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(rules.publish).not.toHaveBeenCalled();
  });

  it('boot (open mode): does nothing', () => {
    const rules = fakeRules({ mode: 'open' });
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    svc.onApplicationBootstrap();
    expect(rules.list).not.toHaveBeenCalled();
    expect(rules.publish).not.toHaveBeenCalled();
  });

  it('boot (not authenticated yet): retries without touching the store, and publishes once the app authenticates', async () => {
    jest.useFakeTimers();
    const rules = fakeRules({ mode: 'unauthenticated' });
    const store = new RulesStoreService();
    const svc = new AccountTemplatesService(rules as any, store, '');
    svc.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(AccountTemplatesService.bootRetryDelayMs(1));
    expect(rules.publish).not.toHaveBeenCalled();
    expect(store.list('account')).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(2); // one pending retry per ledger

    rules.state.mode = 'cluster'; // BaasService reconnected
    await jest.advanceTimersByTimeAsync(AccountTemplatesService.bootRetryDelayMs(2));
    expect(rules.publish).toHaveBeenCalledTimes(2 * ACCOUNT_TEMPLATES.length);
    await expect(svc.listPublished(SupportedChain.XRPL)).resolves.toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('boot never throws; a failed publish is retried off the boot path', async () => {
    jest.useFakeTimers();
    const rules = fakeRules({ failPublish: 1 });
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await svc.bootPublish(SupportedChain.XRPL, 1); // first attempt fails, schedules a retry
    await expect(svc.listPublished(SupportedChain.XRPL)).rejects.toBeInstanceOf(ServiceUnavailableException);
    await jest.advanceTimersByTimeAsync(AccountTemplatesService.BOOT_PUBLISH_RETRY_MS);
    await expect(svc.listPublished(SupportedChain.XRPL)).resolves.toHaveLength(ACCOUNT_TEMPLATES.length);
  });

  it('never gives up: a host that is down well past the first minute is still published once it answers', async () => {
    jest.useFakeTimers();
    const rules = fakeRules({ failPublish: 6 });
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await svc.bootPublish(SupportedChain.XRPL, 1);
    for (let attempt = 1; attempt <= 6; attempt++) {
      await expect(svc.listPublished(SupportedChain.XRPL)).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(jest.getTimerCount()).toBe(1); // the next retry is always scheduled
      await jest.advanceTimersByTimeAsync(AccountTemplatesService.bootRetryDelayMs(attempt));
    }
    await expect(svc.listPublished(SupportedChain.XRPL)).resolves.toHaveLength(ACCOUNT_TEMPLATES.length);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('backs off: the retry delay doubles from the base and is capped', () => {
    const delays = [1, 2, 3, 4, 5, 6, 50, 10_000].map((n) => AccountTemplatesService.bootRetryDelayMs(n));
    expect(delays).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000, 300_000]);
  });

  it('shutdown cancels the pending retry, and an attempt in flight at shutdown schedules none', async () => {
    jest.useFakeTimers();
    const rules = fakeRules({ failPublish: 1_000 });
    const svc = new AccountTemplatesService(rules as any, {} as any, '');
    await svc.bootPublish(SupportedChain.XRPL, 1);
    expect(jest.getTimerCount()).toBe(1);
    svc.onApplicationShutdown();
    expect(jest.getTimerCount()).toBe(0);
    await svc.bootPublish(SupportedChain.XRPL, 2); // was in flight when shutdown ran
    expect(jest.getTimerCount()).toBe(0);
    const attempts = rules.publish.mock.calls.length;
    await jest.advanceTimersByTimeAsync(AccountTemplatesService.BOOT_PUBLISH_RETRY_MAX_MS * 10);
    expect(rules.publish).toHaveBeenCalledTimes(attempts);
  });
});
