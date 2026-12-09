import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { RulesController } from '../../../modules/rules/rules.controller';
import { RulesService } from '../../../modules/rules/rules.service';
import { RulesStoreService } from '../../../modules/rules/rules-store.service';
import { BaasService } from '../../../services/baas.service';
import { ValidatorRules } from '../../../modules/rules/rules.dto';

/**
 * Dual-path tests for the Rules module.
 *
 *  - SDK mode  (`RulesService.isClusterMode() === true`)  → proxy to BaasClient.rules
 *  - Fallback  (`RulesService.isClusterMode() === false`) → in-memory RulesStoreService
 *
 * Pattern mirrors `src/__tests__/services/baas.controller.test.ts`.
 */

const validRule: ValidatorRules = {
  type: 'token',
  version: '3.0',
  symbol: 'TEST',
};

describe('RulesService', () => {
  describe('isRegistered()', () => {
    it('returns false when BaasService is not registered', () => {
      const baas = { isRegistered: () => false, getBaasClient: () => null } as unknown as BaasService;
      const svc = new RulesService(baas);
      expect(svc.isClusterMode()).toBe(false);
    });

    it('returns false when BaasClient lacks the .rules sub-client', () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {}, storage: {} } as any),
      } as unknown as BaasService;
      const svc = new RulesService(baas);
      expect(svc.isClusterMode()).toBe(false);
    });

    it('returns true when BaasClient has the .rules sub-client', () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ rules: { publish: jest.fn() } } as any),
      } as unknown as BaasService;
      const svc = new RulesService(baas);
      expect(svc.isClusterMode()).toBe(true);
    });
  });

  describe('publish (SDK mode)', () => {
    it('proxies to BaasClient.rules.publish', async () => {
      const expected = {
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1700000000.000' },
        rule: validRule,
        publishedAt: '2026-05-29T00:00:00Z',
        owner: 'rWallet',
      };
      const publishMock = jest.fn().mockResolvedValue(expected);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ rules: { publish: publishMock } } as any),
      } as unknown as BaasService;
      const svc = new RulesService(baas);
      const out = await svc.publish(validRule);
      expect(publishMock).toHaveBeenCalledWith(validRule);
      expect(out).toEqual(expected);
    });

    it('throws ServiceUnavailableException when SDK surface is absent', async () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      const svc = new RulesService(baas);
      await expect(svc.publish(validRule)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });
});

describe('RulesStoreService', () => {
  let store: RulesStoreService;
  beforeEach(() => {
    store = new RulesStoreService();
  });

  it('publishes a rule and assigns a synthesised local consensusTimestamp', () => {
    const out = store.publish(validRule);
    expect(out.rule).toEqual(validRule);
    expect(out.ruleRef.consensusTimestamp).toMatch(/^local_\d+_\d+$/);
    expect(out.owner).toBe('anonymous');
  });

  it('rejects malformed rules (missing version)', () => {
    expect(() => store.publish({ type: 'token' } as any)).toThrow(/invalid rule/);
  });

  it('rejects malformed rules (wrong version)', () => {
    expect(() => store.publish({ type: 'token', version: '2.0' } as any)).toThrow(/invalid rule/);
  });

  it('lists rules and filters by type', () => {
    store.publish(validRule);
    store.publish({ type: 'account', version: '3.0' });
    store.publish({ type: 'agent', version: '3.0' });
    expect(store.list()).toHaveLength(3);
    expect(store.list('agent')).toHaveLength(1);
    expect(store.list('topic')).toHaveLength(0);
  });

  it('findOne returns undefined for unknown ts', () => {
    expect(store.findOne('nonexistent')).toBeUndefined();
  });

  it('has no local simulate — a verdict needs the canonical evaluator (fail-closed simulate)', () => {
    expect((store as unknown as { simulate?: unknown }).simulate).toBeUndefined();
  });
});

describe('RulesController', () => {
  let controller: RulesController;
  let store: RulesStoreService;
  let rulesMock: jest.Mocked<Partial<RulesService>>;

  beforeEach(async () => {
    rulesMock = {
      isClusterMode: jest.fn().mockReturnValue(false),
      publish: jest.fn(),
      list: jest.fn(),
      findOne: jest.fn(),
      simulate: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [RulesController],
      providers: [
        RulesStoreService,
        { provide: RulesService, useValue: rulesMock },
        { provide: BaasService, useValue: { isRegistered: () => false } },
      ],
    }).compile();
    controller = module.get(RulesController);
    store = module.get(RulesStoreService);
  });

  describe('publish', () => {
    it('in-memory mode: writes via store', async () => {
      const out = await controller.publish({ rule: validRule });
      expect(out.owner).toBe('anonymous');
      expect(rulesMock.publish).not.toHaveBeenCalled();
    });

    it('cluster mode: proxies via RulesService', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      const sdkResult = {
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1700000000.000' },
        rule: validRule,
        publishedAt: '2026-05-29T00:00:00Z',
        owner: 'rWallet',
      };
      (rulesMock.publish as jest.Mock).mockResolvedValue(sdkResult);
      const out = await controller.publish({ rule: validRule });
      expect(rulesMock.publish).toHaveBeenCalledWith(validRule);
      expect(out).toEqual(sdkResult);
    });

    it('ServiceUnavailableException falls through to in-memory', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      (rulesMock.publish as jest.Mock).mockRejectedValue(new ServiceUnavailableException('not yet'));
      const out = await controller.publish({ rule: validRule });
      expect(out.owner).toBe('anonymous');
    });
  });

  describe('list', () => {
    it('in-memory mode: returns store rules with count', async () => {
      store.publish(validRule);
      const out = await controller.list();
      expect(out.count).toBe(1);
      expect(out.rules[0].rule).toEqual(validRule);
    });

    it('rejects invalid type query', async () => {
      await expect(controller.list('bogus')).rejects.toThrow(/invalid rule type/);
    });

    it('cluster mode: proxies and returns count', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      (rulesMock.list as jest.Mock).mockResolvedValue([{ rule: validRule } as any]);
      const out = await controller.list('token');
      expect(rulesMock.list).toHaveBeenCalledWith('token');
      expect(out.count).toBe(1);
    });
  });

  describe('findOne', () => {
    it('in-memory mode: 404 on missing', async () => {
      await expect(controller.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('in-memory mode: returns the record', async () => {
      const pub = store.publish(validRule);
      const out = await controller.findOne(pub.ruleRef.consensusTimestamp);
      expect(out.ruleRef.consensusTimestamp).toBe(pub.ruleRef.consensusTimestamp);
    });

    it('cluster mode: 404 propagates from SDK null', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      (rulesMock.findOne as jest.Mock).mockResolvedValue(null);
      await expect(controller.findOne('absent')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('simulate', () => {
    it('in-memory mode: 503 "simulate requires a cluster" — never a local isValid', async () => {
      await expect(controller.simulate({ rule: validRule, action: 'mint', context: {} })).rejects.toThrow(
        /simulate requires a cluster/,
      );
      expect(rulesMock.simulate).not.toHaveBeenCalled();
    });

    it('cluster mode: a ServiceUnavailableException propagates (no in-memory verdict)', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      (rulesMock.simulate as jest.Mock).mockRejectedValue(new ServiceUnavailableException('cluster down'));
      await expect(controller.simulate({ rule: validRule, action: 'mint', context: {} })).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('cluster mode: proxies', async () => {
      (rulesMock.isClusterMode as jest.Mock).mockReturnValue(true);
      (rulesMock.simulate as jest.Mock).mockResolvedValue({ isValid: false, reason: 'denied' });
      const out = await controller.simulate({ rule: validRule, action: 'mint', context: { foo: 1 } });
      expect(rulesMock.simulate).toHaveBeenCalled();
      expect(out.isValid).toBe(false);
    });
  });
});
