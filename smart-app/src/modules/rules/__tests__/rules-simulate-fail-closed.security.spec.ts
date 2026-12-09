import { INestApplication, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RulesController } from '../rules.controller';
import { RulesService } from '../rules.service';
import { RulesStoreService } from '../rules-store.service';
import { BaasService } from '../../../services/baas.service';

/**
 * Fail-closed rule simulation, app half.
 *
 * The platform's canonical evaluator denies a bare agent rule (no
 * `actionTypeRestrictions`) and enforces a rule's modules. This app answered
 * `POST /rules/simulate` from a LOCAL stand-in whenever it was not in cluster
 * mode, or the cluster threw a 503 — and that stand-in said `isValid: true`
 * for any rule that merely parsed. A developer rehearsing a policy was told it
 * permits `token.wipe` / an over-cap transfer the platform refuses.
 *
 * There is no offline canonical evaluator in the SDK, so the only honest
 * answer without a cluster is "simulate requires a cluster" — never a verdict.
 */

/** Report Step 2: schema-valid, no `actionTypeRestrictions` / `recipientAllowlist`. */
const BARE_AGENT_RULE = {
  version: '3.0',
  type: 'agent',
  created: '2026-09-14T00:00:00.000Z',
  defaultSecurity: 'full',
  defaultController: 'owner',
  name: 'probe',
  agentType: 'custom',
};

/** Security: a transfer cap of 100 attached as a module. */
const MODULE_BEARING_RULE = {
  version: '3.0',
  type: 'token',
  created: '2026-09-14T00:00:00.000Z',
  defaultSecurity: 'full',
  defaultController: 'owner',
  operations: { transfer: { enabled: true } },
  modules: [{ type: 'limits', config: { maxPerTransaction: '100', dailyLimit: '100' } }],
};

const CASES: Array<{ label: string; body: Record<string, unknown> }> = [
  { label: 'bare agent rule × token.wipe', body: { action: 'token.wipe', rule: BARE_AGENT_RULE } },
  { label: 'bare agent rule × account.delete', body: { action: 'account.delete', rule: BARE_AGENT_RULE } },
  {
    label: 'module-bearing rule × over-cap token.transfer',
    body: { action: 'token.transfer', rule: MODULE_BEARING_RULE, context: { amount: '999999' } },
  },
];

describe('fail-closed simulate — POST /rules/simulate never answers isValid:true without the cluster', () => {
  let app: INestApplication;
  let base: string;
  let rules: { isClusterMode: jest.Mock; simulate: jest.Mock };
  let store: RulesStoreService;

  const simulate = async (body: Record<string, unknown>) => {
    const res = await fetch(`${base}/rules/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? (JSON.parse(text) as any) : undefined };
  };

  beforeEach(async () => {
    rules = { isClusterMode: jest.fn().mockReturnValue(false), simulate: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      controllers: [RulesController],
      providers: [
        RulesStoreService,
        { provide: RulesService, useValue: rules },
        { provide: BaasService, useValue: { isRegistered: () => false } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
    store = moduleRef.get(RulesStoreService);
  });

  afterEach(async () => {
    await app.close();
  });

  describe('open mode (no cluster credentials)', () => {
    it.each(CASES)('$label → 503 "simulate requires a cluster", no verdict', async ({ body }) => {
      const res = await simulate(body);
      expect(res.json?.isValid).not.toBe(true);
      expect(res.status).toBe(503);
      expect(res.text).toMatch(/simulate requires a cluster/i);
      expect(rules.simulate).not.toHaveBeenCalled();
    });

    it('a ruleRef to a locally published bare agent rule gets no verdict either', async () => {
      const published = store.publish(BARE_AGENT_RULE as never);
      const res = await simulate({ action: 'token.wipe', ruleRef: published.ruleRef });
      expect(res.json?.isValid).not.toBe(true);
      expect(res.status).toBe(503);
    });
  });

  describe('cluster mode, cluster unavailable', () => {
    it.each(CASES)('$label → the 503 propagates; no local verdict', async ({ body }) => {
      rules.isClusterMode.mockReturnValue(true);
      rules.simulate.mockRejectedValue(new ServiceUnavailableException('cluster unreachable'));
      const res = await simulate(body);
      expect(res.json?.isValid).not.toBe(true);
      expect(res.status).toBe(503);
      expect(rules.simulate).toHaveBeenCalledTimes(1);
    });
  });

  it('cluster mode, cluster answers: the canonical verdict is passed through untouched', async () => {
    rules.isClusterMode.mockReturnValue(true);
    rules.simulate.mockResolvedValue({ isValid: false, reason: "actionTypeRestrictions: op 'token.wipe' maps to no agent action type — deny (fail-closed)" });
    const res = await simulate(CASES[0].body);
    expect(res.status).toBe(201);
    expect(res.json).toEqual({
      isValid: false,
      reason: "actionTypeRestrictions: op 'token.wipe' maps to no agent action type — deny (fail-closed)",
    });
  });
});
