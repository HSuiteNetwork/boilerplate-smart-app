import { BadRequestException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { baas as sdk } from '@hsuite/smart-engines-sdk';
import { EntitiesController } from '../../../modules/entities/entities.controller';
import { EntitiesService } from '../../../modules/entities/entities.service';
import { EntitiesStoreService } from '../../../modules/entities/entities-store.service';
import { EntityOwnershipRegistry } from '../../../modules/entities/entity-ownership-registry';
import { BaasService } from '../../../services/baas.service';
import {
  CreateAccountEntityDto,
  CreateAgentEntityDto,
  CreateTokenEntityDto,
  CreateTopicEntityDto,
  EntityInfo,
  EntityType,
  RuleRef,
} from '../../../modules/entities/entities.dto';

/**
 * Dual-path tests for the Entities module.
 *
 * Same shape as `rules.service.test.ts` and `baas.controller.test.ts`:
 *  - SDK mode  → proxy to BaasClient.entities
 *  - Fallback  → EntitiesStoreService
 *  - SDK 3.3.0 gap → ServiceUnavailableException → controller falls through.
 */

const ruleRef: RuleRef = { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1700000000.000' };

const tokenDto: CreateTokenEntityDto = {
  chain: 'hedera',
  name: 'Test Token',
  symbol: 'TST',
  decimals: 8,
  initialSupply: '0',
  ruleRef,
};
const accountDto: CreateAccountEntityDto = { chain: 'xrpl', ruleRef };
const topicDto: CreateTopicEntityDto = { chain: 'hedera', ruleRef };
const agentDto: CreateAgentEntityDto = { primaryChain: 'hedera', ruleRef, name: 'Alpha' };
describe('EntityOwnershipRegistry', () => {
  // Empty persistPath disables on-disk writes — the whole suite stays in-memory
  // (no filesystem touched), mirroring the FunctionOwnershipRegistry contract.
  it('setOwner then getOwner round-trips the recorded owner', () => {
    const reg = new EntityOwnershipRegistry('');
    reg.setOwner('ent-1', 'rAlice');
    expect(reg.getOwner('ent-1')).toBe('rAlice');
  });

  it('setOwner keeps the first owner', () => {
    const reg = new EntityOwnershipRegistry('');
    reg.setOwner('ent-1', 'rAlice');
    reg.setOwner('ent-1', 'rBob');
    expect(reg.getOwner('ent-1')).toBe('rAlice');
  });

  it('getOwner returns undefined for an unrecorded (app-owned/shared) entity', () => {
    const reg = new EntityOwnershipRegistry('');
    expect(reg.getOwner('never-recorded')).toBeUndefined();
  });

  it('delete drops the ownership record (reverts to app-owned/shared)', () => {
    const reg = new EntityOwnershipRegistry('');
    reg.setOwner('ent-1', 'rAlice');
    reg.delete('ent-1');
    expect(reg.getOwner('ent-1')).toBeUndefined();
  });

  it('empty persistPath is a pure in-memory no-op (records still work, no file writes)', () => {
    // With '' the registry never resolves a sibling file path, so setOwner/delete
    // are in-memory only — they must still behave correctly without persistence.
    const reg = new EntityOwnershipRegistry('');
    reg.setOwner('ent-1', 'rAlice');
    reg.setOwner('ent-2', 'rBob');
    expect(reg.getOwner('ent-1')).toBe('rAlice');
    expect(reg.getOwner('ent-2')).toBe('rBob');
    reg.delete('ent-2');
    expect(reg.getOwner('ent-2')).toBeUndefined();
    expect(reg.getOwner('ent-1')).toBe('rAlice');
  });

  it('markDeleted tombstones an entity while preserving owner/agent records', () => {
    const reg = new EntityOwnershipRegistry('');
    reg.setOwner('ent-1', 'rAlice');
    reg.setAgentId('ent-1', 'agent-1');
    reg.markDeleted('ent-1');
    expect(reg.isDeleted('ent-1')).toBe(true);
    expect(reg.getOwner('ent-1')).toBe('rAlice');
    expect(reg.getAgentId('ent-1')).toBe('agent-1');
  });
});

describe('EntitiesService', () => {
  describe('isRegistered()', () => {
    it('returns false when BaasService is not registered', () => {
      const baas = { isRegistered: () => false, getBaasClient: () => null } as unknown as BaasService;
      expect(new EntitiesService(baas).isClusterMode()).toBe(false);
    });

    it('returns false when BaasClient lacks .entities', () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      expect(new EntitiesService(baas).isClusterMode()).toBe(false);
    });

    it('returns true when BaasClient has .entities', () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { createToken: jest.fn() } } as any),
      } as unknown as BaasService;
      expect(new EntitiesService(baas).isClusterMode()).toBe(true);
    });
  });

  describe('SDK mode proxies', () => {
    it('createToken proxies', async () => {
      const mock = jest.fn().mockResolvedValue({ entityId: '0.0.99999', chainAccounts: { treasury: '0.0.1' } });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { createToken: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).createToken(tokenDto);
      expect(mock).toHaveBeenCalledWith({ ...tokenDto, platformPaid: true }, undefined);
      expect(out.entityId).toBe('0.0.99999');
    });

    // XRPL has no single-shot create (the validator refuses it; the SDK's
    // `createX` would run the DKG first). The smart-app never pays a customer's
    // reserve on these routes, so it neither attaches its own `fundWith` nor
    // sends anything: a 400 naming the two-phase routes, with no cluster call,
    // as the app (no customer token) or for a customer.
    describe.each([
      ['createToken', 'token', { ...tokenDto, chain: 'xrpl' }],
      ['createAccount', 'account', { chain: 'xrpl', ruleRef }],
    ] as const)('%s on xrpl', (method, entity, dto) => {
      const harness = () => {
        const sdkCreate = jest.fn().mockResolvedValue({ entityId: 'ent', chainAccounts: {} });
        const customerCreate = jest.fn().mockResolvedValue({ entityId: 'ent', chainAccounts: {} });
        const appFunding = jest.fn();
        const appFundWith = jest.fn();
        const baas = {
          isRegistered: () => true,
          getBaasClient: () => ({ entities: { [method]: sdkCreate } } as any),
          forCustomer: () => ({ entities: { [method]: customerCreate } }),
          appPaidCreateFunding: appFunding,
          buildAppXrplFundWith: appFundWith,
        } as unknown as BaasService;
        return { service: new EntitiesService(baas), sdkCreate, customerCreate, appFunding, appFundWith };
      };

      it.each([
        ['as the app', undefined],
        ['for a customer', 'customer-token'],
      ])('%s: 400 naming prepare/finalize, nothing sent, the app never pays', async (_who, token) => {
        const h = harness();
        const call = (h.service as any)[method](dto, undefined, token) as Promise<unknown>;
        await expect(call).rejects.toBeInstanceOf(BadRequestException);
        await expect(call).rejects.toThrow(`/entities/prepare-${entity}`);
        expect(h.sdkCreate).not.toHaveBeenCalled();
        expect(h.customerCreate).not.toHaveBeenCalled();
        expect(h.appFunding).not.toHaveBeenCalled();
        expect(h.appFundWith).not.toHaveBeenCalled();
      });
    });

    // SDK 12: a create resolves `Product | AdmittedOperation`. Without `{ wait: false }` the SDK
    // waits and resolves the product; an admission that still comes back is not a product.
    describe('waited creates (SDK 12)', () => {
      const withCreate = (createToken: jest.Mock) => {
        const ownership = { getOwner: jest.fn(), setOwner: jest.fn(), setAgentId: jest.fn() };
        const baas = {
          isRegistered: () => true,
          getBaasClient: () => ({ entities: { createToken } } as any),
        } as unknown as BaasService;
        const service = new EntitiesService(baas, '');
        (service as any).ownership = ownership;
        return { service, ownership };
      };

      it('an admission still pending is OperationPendingError with its operationId, and records no owner', async () => {
        const { service, ownership } = withCreate(jest.fn().mockResolvedValue({ operationId: 'op-1', status: 'pending' }));
        const call = service.createToken(tokenDto, 'rAlice');
        await expect(call).rejects.toBeInstanceOf(sdk.OperationPendingError);
        await expect(call).rejects.toMatchObject({ operationId: 'op-1' });
        expect(ownership.setOwner).not.toHaveBeenCalled();
      });

      it('an aborted admission is OperationAbortedError, never a product', async () => {
        const { service, ownership } = withCreate(jest.fn().mockResolvedValue({ operationId: 'op-2', status: 'aborted' }));
        await expect(service.createToken(tokenDto, 'rAlice')).rejects.toBeInstanceOf(sdk.OperationAbortedError);
        expect(ownership.setOwner).not.toHaveBeenCalled();
      });

      it("the SDK's own OperationPendingError (wait budget spent) propagates unchanged", async () => {
        const pending = new sdk.OperationPendingError('still pending', 'op-3');
        const { service, ownership } = withCreate(jest.fn().mockRejectedValue(pending));
        await expect(service.createToken(tokenDto, 'rAlice')).rejects.toBe(pending);
        expect(ownership.setOwner).not.toHaveBeenCalled();
      });

      it('the product passes through and records the owner', async () => {
        const { service, ownership } = withCreate(jest.fn().mockResolvedValue({ entityId: '0.0.7', chainAccounts: {} }));
        await expect(service.createToken(tokenDto, 'rAlice')).resolves.toMatchObject({ entityId: '0.0.7' });
        expect(ownership.setOwner).toHaveBeenCalledWith('0.0.7', 'rAlice');
      });

      describe('a waited agent finalize', () => {
        const withExecute = (executeCreateAgent: jest.Mock) => {
          const ownership = { getOwner: jest.fn(), setOwner: jest.fn(), setAgentId: jest.fn() };
          const baas = {
            isRegistered: () => true,
            getBaasClient: () => ({ entities: { executeCreateAgent } } as any),
          } as unknown as BaasService;
          const service = new EntitiesService(baas, '');
          (service as any).ownership = ownership;
          return { service, ownership };
        };
        const finalize = { entityId: 'agent-0f', chain: 'xrpl' as const, signedFundingBlob: 'BLOB' };

        it("records the SDK's registry agentId, not the entityId", async () => {
          const { service, ownership } = withExecute(
            jest.fn().mockResolvedValue({ entityId: 'agent-0f', agentId: 'reg-0f', chainAccounts: {} }),
          );
          await expect(service.finalizeCreateAgent(finalize, 'rAlice')).resolves.toMatchObject({ agentId: 'reg-0f' });
          expect(ownership.setAgentId).toHaveBeenCalledTimes(1);
          expect(ownership.setAgentId).toHaveBeenCalledWith('agent-0f', 'reg-0f');
        });

        it('a result without an agentId never records the entityId as the agentId', async () => {
          const { service, ownership } = withExecute(jest.fn().mockResolvedValue({ entityId: 'agent-0f', chainAccounts: {} }));
          await service.finalizeCreateAgent(finalize, 'rAlice');
          expect(ownership.setOwner).toHaveBeenCalledWith('agent-0f', 'rAlice');
          expect(ownership.setAgentId).not.toHaveBeenCalled();
        });

        it("the SDK's OperationResultInvalidError propagates unchanged and records nothing", async () => {
          const invalid = new sdk.OperationResultInvalidError('finalized without a registry agentId', 'op-4');
          const { service, ownership } = withExecute(jest.fn().mockRejectedValue(invalid));
          await expect(service.finalizeCreateAgent(finalize, 'rAlice')).rejects.toBe(invalid);
          expect(ownership.setOwner).not.toHaveBeenCalled();
          expect(ownership.setAgentId).not.toHaveBeenCalled();
        });
      });
    });

    it('throws ServiceUnavailableException when SDK 3.3.0 surface absent', async () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      await expect(new EntitiesService(baas).createToken(tokenDto)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('END-USER-pays account flow (prepare / finalize)', () => {
    it('prepareCreateAccount forwards payerAccountId to the SDK and returns the prepared funding tx', async () => {
      const prepared = {
        entityId: 'ent_1',
        chain: 'xrpl',
        address: 'rEntity',
        reserveRequirement: '13',
        prepared: [{ transactionBytes: 'AABB', transactionId: 'p1' }],
      };
      const mock = jest.fn().mockResolvedValue(prepared);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { prepareCreateAccount: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).prepareCreateAccount({
        chain: 'xrpl',
        ruleRef,
        payerAccountId: 'rPayer',
      });
      expect(mock).toHaveBeenCalledWith({
        chain: 'xrpl',
        ruleRef,
        payerAccountId: 'rPayer',
      }, undefined);
      expect(out.entityId).toBe('ent_1');
      expect(out.address).toBe('rEntity');
    });

    it('finalizeCreateAccount proxies execute-create and returns the REAL account', async () => {
      const mock = jest.fn().mockResolvedValue({
        entityId: 'ent_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAccount' },
        transactionId: 'fin_tx',
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { executeCreateAccount: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).finalizeCreateAccount({
        entityId: 'ent_1',
        chain: 'xrpl',
      });
      expect(mock).toHaveBeenCalledWith({
        entityId: 'ent_1',
        chain: 'xrpl',
        signedFundingBlob: undefined,
        createTxId: undefined,
      });
      expect(out.chainAccounts.xrpl).toBe('rRealAccount');
    });

    it('prepareCreateAccount forwards the Hedera chain + payer (no funding address/reserve)', async () => {
      // Hedera prepare returns a base64 AccountCreate (no fundable address /
      // reserve — the 0.0.x id is receipt-only). The service is chain-agnostic:
      // it must forward chain=hedera + the payer through to the SDK verbatim.
      const prepared = {
        entityId: 'ent_hed',
        chain: 'hedera',
        address: '',
        reserveRequirement: '0',
        prepared: [{ transactionBytes: 'base64:accountcreate', transactionId: '0.0.7@1.2' }],
      };
      const mock = jest.fn().mockResolvedValue(prepared);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { prepareCreateAccount: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).prepareCreateAccount({
        chain: 'hedera',
        ruleRef,
        payerAccountId: '0.0.5000',
      });
      expect(mock).toHaveBeenCalledWith({
        chain: 'hedera',
        ruleRef,
        payerAccountId: '0.0.5000',
      }, undefined);
      expect(out.address).toBe('');
      expect(out.prepared[0].transactionId).toBe('0.0.7@1.2');
    });

    it('finalizeCreateAccount threads the Hedera createTxId (and no signedFundingBlob)', async () => {
      // Hedera is NOT a relay chain: the user submits the AccountCreate directly,
      // so finalize carries NO signedFundingBlob but DOES carry createTxId (the
      // prepared create's TransactionId) so the validator resolves the 0.0.x id
      // from the receipt.
      const mock = jest.fn().mockResolvedValue({
        entityId: 'ent_hed',
        ruleRef,
        chainAccounts: { hedera: '0.0.98765' },
        transactionId: '0.0.7@1.2',
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { executeCreateAccount: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).finalizeCreateAccount({
        entityId: 'ent_hed',
        chain: 'hedera',
        createTxId: '0.0.7@1.2',
      });
      expect(mock).toHaveBeenCalledWith({
        entityId: 'ent_hed',
        chain: 'hedera',
        signedFundingBlob: undefined,
        createTxId: '0.0.7@1.2',
      });
      expect(out.chainAccounts.hedera).toBe('0.0.98765');
    });

    it('prepareCreateAccount throws ServiceUnavailable when the SDK surface is absent', async () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      await expect(
        new EntitiesService(baas).prepareCreateAccount({
          chain: 'xrpl',
          ruleRef,
          payerAccountId: 'rPayer',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('END-USER-pays agent flow (prepare / finalize)', () => {
    it('prepareCreateAgent forwards the agent fields + payerAccountId to the SDK and returns the prepared funding tx', async () => {
      const prepared = {
        entityId: 'agt_1',
        chain: 'xrpl',
        address: 'rAgentEntity',
        reserveRequirement: '13',
        prepared: [{ transactionBytes: 'EEFF', transactionId: 'p1' }],
      };
      const mock = jest.fn().mockResolvedValue(prepared);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { prepareCreateAgent: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).prepareCreateAgent({
        primaryChain: 'xrpl',
        ruleRef,
        name: 'Alpha',
        agentType: 'trading',
        payerAccountId: 'rPayer',
      });
      expect(mock).toHaveBeenCalledWith({
        primaryChain: 'xrpl',
        ruleRef,
        name: 'Alpha',
        agentType: 'trading',
        payerAccountId: 'rPayer',
      }, undefined);
      expect(out.entityId).toBe('agt_1');
      expect(out.address).toBe('rAgentEntity');
    });

    it('finalizeCreateAgent proxies execute-create and returns the REAL agent', async () => {
      const mock = jest.fn().mockResolvedValue({
        entityId: 'agt_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAgent' },
        transactionId: 'fin_tx',
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { executeCreateAgent: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).finalizeCreateAgent({
        entityId: 'agt_1',
        chain: 'xrpl',
        signedFundingBlob: 'BLOB',
      });
      expect(mock).toHaveBeenCalledWith({
        entityId: 'agt_1',
        chain: 'xrpl',
        signedFundingBlob: 'BLOB',
        createTxId: undefined,
      });
      expect(out.chainAccounts.xrpl).toBe('rRealAgent');
    });

    it('prepareCreateAgent throws ServiceUnavailable when the SDK surface is absent', async () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      await expect(
        new EntitiesService(baas).prepareCreateAgent({
          primaryChain: 'xrpl',
          ruleRef,
          name: 'Alpha',
          payerAccountId: 'rPayer',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe("a customer's create/list rides their typed forCustomer view", () => {
    /**
     * The app's client and the customer's view are separate mocks: a call for a
     * customer must reach only the view `forCustomer(token)` returned.
     */
    const harness = (customerEntities: Record<string, jest.Mock>) => {
      const appEntities = { listByOwner: jest.fn(), prepareCreateAccount: jest.fn(), executeCreateAccount: jest.fn() };
      const forCustomer = jest.fn(() => ({ entities: customerEntities }));
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: appEntities }),
        forCustomer,
      } as unknown as BaasService;
      return { service: new EntitiesService(baas), forCustomer, appEntities };
    };
    const listed = (extra: Record<string, unknown> = {}) => ({
      entities: [
        {
          entityId: 'ent_raw',
          entityType: 'account',
          chain: 'xrpl',
          chainAccounts: { xrpl: 'rRaw' },
          ownerWallet: 'rUser1',
          ruleRef,
          createdAt: new Date().toISOString(),
          ...extra,
        },
      ],
      count: 1,
    });

    it.each([
      ['without', undefined],
      ['with', 'ED-pubkey'],
    ])('prepareCreateAccount (%s appOwnerPublicKey) is sponsored on the customer view, never the app client', async (_w, appOwnerPublicKey) => {
      const prepareCreateAccount = jest.fn().mockResolvedValue({
        entityId: 'ent_raw', chain: 'xrpl', address: 'rRaw', reserveRequirement: '13', prepared: [],
      });
      const h = harness({ prepareCreateAccount });
      const out = await h.service.prepareCreateAccount(
        { chain: 'xrpl', ruleRef, payerAccountId: 'rPayer', appOwnerPublicKey },
        'cust-jwt',
      );
      expect(h.forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(prepareCreateAccount).toHaveBeenCalledWith(
        { chain: 'xrpl', ruleRef, payerAccountId: 'rPayer', appOwnerPublicKey },
        { sponsorCustomerWrite: true },
      );
      expect(h.appEntities.prepareCreateAccount).not.toHaveBeenCalled();
      expect(out.entityId).toBe('ent_raw');
    });

    it('finalizeCreateAccount is unsponsored on the customer view, and sends no appOwnerPublicKey (the host execute DTO has none)', async () => {
      const executeCreateAccount = jest.fn().mockResolvedValue({
        entityId: 'ent_partial_app_owner', chainAccounts: { xrpl: 'rRaw' },
      });
      const h = harness({ executeCreateAccount });
      await h.service.finalizeCreateAccount(
        {
          entityId: 'ent_partial_app_owner',
          chain: 'xrpl',
          signedFundingBlob: 'signed',
          createTxId: 'tx-1',
          appOwnerPublicKey: 'ED-pubkey',
        },
        'rPayer',
        'cust-jwt',
      );
      expect(h.forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(executeCreateAccount).toHaveBeenCalledTimes(1);
      expect(executeCreateAccount.mock.calls[0]).toEqual([
        { entityId: 'ent_partial_app_owner', chain: 'xrpl', signedFundingBlob: 'signed', createTxId: 'tx-1' },
      ]);
      expect(h.appEntities.executeCreateAccount).not.toHaveBeenCalled();
    });

    it('listForOwner reads as the customer: listByOwner on their view, with the type and no owner the caller chooses', async () => {
      const listByOwner = jest.fn().mockResolvedValue(listed());
      const h = harness({ listByOwner });
      const out = await h.service.listForOwner('rUser1', 'account', 'cust-jwt');
      expect(h.forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(listByOwner).toHaveBeenCalledWith({ type: 'account' });
      expect(h.appEntities.listByOwner).not.toHaveBeenCalled();
      expect(out).toHaveLength(1);
      expect(out[0].entityId).toBe('ent_raw');
      expect(out[0].owner).toBe('rUser1');
    });

    it('surfaces securityMode from the host entity read onto the mapped EntityInfo', async () => {
      // SDK 5.1.0 moved securityMode off create/withdraw and ONTO entity READS:
      // the host resolves partial-vs-full from the account's rule and returns it
      // on the read. clusterToApp must pass it through verbatim.
      const h = harness({ listByOwner: jest.fn().mockResolvedValue(listed({ entityId: 'ent_partial', securityMode: 'partial' })) });
      const out = await h.service.listForOwner('rUser1', 'account', 'cust-jwt');
      expect(out[0].securityMode).toBe('partial');
    });

    it('leaves securityMode undefined when the host entity read omits it', async () => {
      const h = harness({ listByOwner: jest.fn().mockResolvedValue(listed({ entityId: 'ent_plain' })) });
      const out = await h.service.listForOwner('rUser1', 'account', 'cust-jwt');
      expect(out[0].securityMode).toBeUndefined();
    });
  });

  describe('END-USER-pays token flow (prepare / finalize)', () => {
    it('prepareCreateToken forwards the token fields + payerAccountId to the SDK and returns the prepared funding tx', async () => {
      const prepared = {
        entityId: 'tok_1',
        chain: 'xrpl',
        address: 'rTokenEntity',
        reserveRequirement: '13',
        prepared: [{ transactionBytes: 'CCDD', transactionId: 'p1' }],
      };
      const mock = jest.fn().mockResolvedValue(prepared);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { prepareCreateToken: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).prepareCreateToken({
        chain: 'xrpl',
        name: 'Test Token',
        symbol: 'TST',
        decimals: 8,
        initialSupply: '0',
        ruleRef,
        payerAccountId: 'rPayer',
      });
      expect(mock).toHaveBeenCalledWith({
        chain: 'xrpl',
        name: 'Test Token',
        symbol: 'TST',
        decimals: 8,
        initialSupply: '0',
        ruleRef,
        memo: undefined,
        payerAccountId: 'rPayer',
      }, undefined);
      expect(out.entityId).toBe('tok_1');
      expect(out.address).toBe('rTokenEntity');
    });

    it('finalizeCreateToken proxies execute-create and returns the REAL token', async () => {
      const mock = jest.fn().mockResolvedValue({
        entityId: 'tok_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealToken' },
        transactionId: 'fin_tx',
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { executeCreateToken: mock } } as any),
      } as unknown as BaasService;
      const out = await new EntitiesService(baas).finalizeCreateToken({
        entityId: 'tok_1',
        chain: 'xrpl',
      });
      expect(mock).toHaveBeenCalledWith({
        entityId: 'tok_1',
        chain: 'xrpl',
        signedFundingBlob: undefined,
        createTxId: undefined,
      });
      expect(out.chainAccounts.xrpl).toBe('rRealToken');
    });

    it('prepareCreateToken throws ServiceUnavailable when the SDK surface is absent', async () => {
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ db: {} } as any),
      } as unknown as BaasService;
      await expect(
        new EntitiesService(baas).prepareCreateToken({
          chain: 'xrpl',
          name: 'T',
          symbol: 'T',
          decimals: 8,
          initialSupply: '0',
          ruleRef,
          payerAccountId: 'rPayer',
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  // Security: GET /entities/:id reads AS the caller. The app's own
  // client reads the APP's entities (the host's read owner is the app wallet),
  // which a customer must not reach through this route.
  describe('findOne reads as the customer', () => {
    const makeBaas = () => {
      const appGet = jest.fn().mockResolvedValue({ entityId: 'ent_app', type: 'account', chainAccounts: {} });
      const customerGet = jest.fn().mockResolvedValue({ entityId: 'ent_1', type: 'token', chainAccounts: {} });
      const forCustomer = jest.fn((token?: string) => {
        if (!token) throw new UnauthorizedException('customer-session bearer required');
        return { entities: { get: customerGet } };
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities: { get: appGet } }) as any,
        forCustomer,
      } as unknown as BaasService;
      return { baas, appGet, customerGet, forCustomer };
    };

    it("goes through the customer's view with their bearer, never the app client", async () => {
      const { baas, appGet, customerGet, forCustomer } = makeBaas();
      const out = await new EntitiesService(baas, '').findOne('ent_1', 'cust-jwt');
      expect(out?.entityId).toBe('ent_1');
      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(customerGet).toHaveBeenCalledWith('ent_1');
      expect(appGet).not.toHaveBeenCalled();
    });

    it('a host 404 (absent, or owned by someone else) is null', async () => {
      const { baas, customerGet } = makeBaas();
      customerGet.mockRejectedValue(Object.assign(new Error('not found'), { statusCode: 404 }));
      await expect(new EntitiesService(baas, '').findOne('ent_x', 'cust-jwt')).resolves.toBeNull();
    });

    it('no bearer is a 401, never a read with the app authority', async () => {
      const { baas, appGet } = makeBaas();
      await expect(new EntitiesService(baas, '').findOne('ent_1', undefined)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(appGet).not.toHaveBeenCalled();
    });
  });

  /**
   * Two-tier ownership coverage. Mirrors `functions.service.spec.ts` — a faked
   * cluster backed by an in-memory map so createX → listByOwner/get round-trip the
   * entity, while the app-side EntityOwnershipRegistry (the cluster records carry
   * NO owner) scopes visibility. Constructed with `new EntitiesService(baas, '')`
   * so the registry stays in-memory (no file writes in tests).
   */
  describe('who the host says owns and finalizes', () => {
    const withEntities = (entities: Record<string, jest.Mock>) =>
      new EntitiesService(
        {
          isRegistered: () => true,
            getBaasClient: () => ({ entities }),
          forCustomer: () => ({ entities }),
        } as unknown as BaasService,
        '',
      );

    it('the host names the owner; the local record only fills in one it leaves out', async () => {
      const get = jest.fn().mockResolvedValue({ entityId: 'ent_1', type: 'token', chainAccounts: {} });
      const service = withEntities({ get });
      (service as any).ownership.setOwner('ent_1', 'rLocal');
      expect((await service.findOne('ent_1', 'cust-jwt'))?.owner).toBe('rLocal');
      get.mockResolvedValue({ entityId: 'ent_1', type: 'token', chainAccounts: {}, owner: 'rHost' });
      expect((await service.findOne('ent_1', 'cust-jwt'))?.owner).toBe('rHost');
    });

    it("another customer's draft and an unknown id get the same answer", async () => {
      const execute = jest.fn().mockRejectedValue(Object.assign(new Error('Entity not found'), { statusCode: 404 }));
      const service = withEntities({ executeCreateAccount: execute });
      (service as any).ownership.setOwner('ent_1', 'rAlice');
      const finalize = (entityId: string) =>
        service.finalizeCreateAccount({ entityId, chain: 'xrpl' } as never, 'rBob', 'cust-jwt').catch((e) => e);
      const foreign = await finalize('ent_1');
      expect(execute).not.toHaveBeenCalled();
      const unknown = await finalize('ent_2');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(foreign.getResponse()).toEqual({ statusCode: 404, error: 'Not Found', message: 'entity ent_1 not found' });
      expect(unknown.getResponse()).toEqual({ ...foreign.getResponse(), message: 'entity ent_2 not found' });
    });
  });

  describe('two-tier ownership', () => {
    type StoredEntity = EntityInfo;

    /**
     * Build a faked cluster whose createToken/listByOwner/get are backed by the
     * same in-memory map. `registered` toggles cluster vs open mode. The cluster
     * records DON'T carry an owner — the service's registry is the source of truth.
     */
    const makeService = (registered: boolean): EntitiesService => {
      const records = new Map<string, StoredEntity>();
      let seq = 0;
      const entities = {
        createToken: jest.fn(async (dto: any) => {
          seq += 1;
          const entityId = `ent_${seq}`;
          records.set(entityId, {
            entityId,
            type: 'token',
            chain: dto.chain,
            chainAccounts: {},
            createdAt: new Date().toISOString(),
          });
          return { entityId, chainAccounts: {} };
        }),
        createAgent: jest.fn(async (dto: any) => {
          seq += 1;
          const entityId = `agt_${seq}`;
          records.set(entityId, {
            entityId,
            type: 'agent',
            chain: dto.primaryChain,
            chainAccounts: {},
            createdAt: new Date().toISOString(),
          });
          return { entityId, agentId: `agent_${seq}`, chainAccounts: {} };
        }),
        listByOwner: jest.fn(async (arg?: { type?: EntityType }) => {
          const all = Array.from(records.values());
          return { entities: arg?.type ? all.filter((e) => e.type === arg.type) : all };
        }),
        get: jest.fn(async (id: string) => records.get(id) ?? null),
        delete: jest.fn().mockResolvedValue({ deleted: true }),
      };
      const baas = {
        isRegistered: () => registered,
        getBaasClient: () => (registered ? ({ entities } as any) : null),
        // The customer's view: reads go to the same faked records.
        forCustomer: (token?: string) => {
          if (!token) throw new UnauthorizedException('customer-session bearer required');
          return { entities } as any;
        },
      } as unknown as BaasService;
      return new EntitiesService(baas, '');
    };

    it('createToken with an owner records it; the merged list/findOne reflect it', async () => {
      const service = makeService(true);
      const out = await service.createToken(tokenDto, 'rUser1');
      expect((await service.findOne(out.entityId, 'cust-jwt'))?.owner).toBe('rUser1');
      const listed = (await service.list()).find((e) => e.entityId === out.entityId);
      expect(listed?.owner).toBe('rUser1');
    });

    it('createToken WITHOUT an owner stays app-owned (owner undefined)', async () => {
      const service = makeService(true);
      const out = await service.createToken(tokenDto);
      expect((await service.findOne(out.entityId, 'cust-jwt'))?.owner).toBeUndefined();
    });

    it('createAgent records the executable agentId even for an app-owned/shared agent', async () => {
      const service = makeService(true);
      const out = await service.createAgent(agentDto);
      expect(out.agentId).toMatch(/^agent_\d+$/);
      expect((await service.findOne(out.entityId, 'cust-jwt'))?.agentId).toBe(out.agentId);
      const listed = (await service.list()).find((e) => e.entityId === out.entityId);
      expect(listed?.agentId).toBe(out.agentId);
    });

    it('listForOwner returns app-owned ∪ own and hides another user', async () => {
      const service = makeService(true);
      const shared = await service.createToken(tokenDto); // app-owned
      const mine = await service.createToken(tokenDto, 'rUser1');
      const theirs = await service.createToken(tokenDto, 'rUser2');

      const view = (await service.listForOwner('rUser1')).map((e) => e.entityId);
      expect(view).toEqual(expect.arrayContaining([shared.entityId, mine.entityId]));
      expect(view).not.toContain(theirs.entityId);
    });

    it('listForOwner with no caller returns the full list (pre-login open behavior)', async () => {
      const service = makeService(true);
      const shared = await service.createToken(tokenDto);
      const mine = await service.createToken(tokenDto, 'rUser1');
      const all = (await service.listForOwner(undefined)).map((e) => e.entityId);
      expect(all).toEqual(expect.arrayContaining([shared.entityId, mine.entityId]));
    });

    it('listForOwner throws ServiceUnavailable off-cluster (controller falls through to the store)', async () => {
      // The SERVICE's listForOwner reaches the cluster via list() → entityOp,
      // which throws ServiceUnavailable when unregistered. The CONTROLLER catches
      // that and routes the open-mode/full-list behavior to the in-memory store's
      // own listForOwner (covered in the EntitiesStoreService + controller specs).
      const service = makeService(false);
      await expect(service.listForOwner('rUser1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('internal list() stays UNFILTERED (sees every owner)', async () => {
      const service = makeService(true);
      const shared = await service.createToken(tokenDto);
      const mine = await service.createToken(tokenDto, 'rUser1');
      const theirs = await service.createToken(tokenDto, 'rUser2');
      const ids = (await service.list()).map((e) => e.entityId);
      expect(ids).toEqual(expect.arrayContaining([shared.entityId, mine.entityId, theirs.entityId]));
    });

    it('remove tombstones an entity so it disappears from list/findOne', async () => {
      const service = makeService(true);
      const out = await service.createToken(tokenDto, 'rUser1');
      expect(await service.remove(out.entityId, 'rUser1', 'cust-jwt')).toBe(true);
      expect(await service.findOne(out.entityId, 'cust-jwt')).toBeNull();
      const ids = (await service.list()).map((e) => e.entityId);
      expect(ids).not.toContain(out.entityId);
      const view = (await service.listForOwner('rUser1')).map((e) => e.entityId);
      expect(view).not.toContain(out.entityId);
    });

    it('remove denies a non-owner in cluster mode', async () => {
      const service = makeService(true);
      const out = await service.createToken(tokenDto, 'rUser1');
      expect(await service.remove(out.entityId, 'rUser2', 'cust-jwt')).toBe(false);
      expect(await service.findOne(out.entityId, 'cust-jwt')).not.toBeNull();
    });

    /**
     * Host-forwarded deletes (customer token present). The host tombstone is
     * the authoritative delete; a local-only tombstone masking a host failure
     * is exactly how "deleted" entities kept resurfacing cross-cluster.
     */
    const makeServiceWithHostDelete = (hostDelete: jest.Mock) => {
      const records = new Map<string, StoredEntity>();
      let seq = 0;
      const entities = {
        createToken: jest.fn(async (dto: any) => {
          seq += 1;
          const entityId = `ent_${seq}`;
          records.set(entityId, {
            entityId,
            type: 'token',
            chain: dto.chain,
            chainAccounts: {},
            createdAt: new Date().toISOString(),
          });
          return { entityId, chainAccounts: {} };
        }),
        listByOwner: jest.fn(async () => ({ entities: Array.from(records.values()) })),
        get: jest.fn(async (id: string) => records.get(id) ?? null),
      };
      const forCustomer = jest.fn(() => ({ entities: { ...entities, delete: hostDelete } }) as any);
      const baas = {
        isRegistered: () => true,
        getBaasClient: () => ({ entities } as any),
        forCustomer,
      } as unknown as BaasService;
      return new EntitiesService(baas, '');
    };

    it.each([
      ['', false, undefined],
      [' with force', true, { force: true }],
    ])('remove%s deletes on the host AS the customer (onBehalfOf), on their view', async (_l, force, options) => {
      const hostDelete = jest.fn().mockResolvedValue({ deleted: true });
      const service = makeServiceWithHostDelete(hostDelete);
      const out = await service.createToken(tokenDto, 'rUser1');

      expect(await service.remove(out.entityId, 'rUser1', 'cust-jwt', force)).toBe(true);
      expect(hostDelete).toHaveBeenCalledWith(out.entityId, options, { onBehalfOf: 'cust-jwt' });
      expect(await service.findOne(out.entityId, 'cust-jwt')).toBeNull();
    });

    it('remove is FAIL-LOUD: a non-404 host delete failure propagates and does NOT tombstone locally', async () => {
      const hostDelete = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('host unavailable'), { statusCode: 503 }));
      const service = makeServiceWithHostDelete(hostDelete);
      const out = await service.createToken(tokenDto, 'rUser1');

      await expect(service.remove(out.entityId, 'rUser1', 'cust-jwt')).rejects.toThrow(
        'host unavailable',
      );
      // The entity must still be visible — pretending the delete succeeded is
      // the masked-failure mode this test pins against.
      expect(await service.findOne(out.entityId, 'cust-jwt')).not.toBeNull();
    });

    it('remove treats a host 404 as already-deleted and tombstones locally', async () => {
      const hostDelete = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('not found'), { statusCode: 404 }));
      const service = makeServiceWithHostDelete(hostDelete);
      const out = await service.createToken(tokenDto, 'rUser1');

      expect(await service.remove(out.entityId, 'rUser1', 'cust-jwt')).toBe(true);
      expect(await service.findOne(out.entityId, 'cust-jwt')).toBeNull();
    });

    it('clusterToApp prefers the chain that actually has an address when ruleRef conflicts', async () => {
      const entityId = 'ent_chain_test';
      const records = new Map<string, any>();
      records.set(entityId, {
        entityId,
        type: 'account',
        chainAccounts: { xrpl: 'rTest' },
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1700000000.000' },
        createdAt: new Date().toISOString(),
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () =>
          ({
            entities: {
              listByOwner: jest.fn(async () => ({ entities: Array.from(records.values()) })),
              get: jest.fn(async (id: string) => records.get(id) ?? null),
            },
          } as any),
      } as unknown as BaasService;
      const s = new EntitiesService(baas, '');
      const listed = (await s.list()).find((e) => e.entityId === entityId);
      expect(listed?.chain).toBe('xrpl');
    });

    it('clusterToApp falls back to ruleRef.chain when the address chain is ambiguous', async () => {
      const entityId = 'ent_chain_ambiguous';
      const records = new Map<string, any>();
      records.set(entityId, {
        entityId,
        type: 'account',
        chainAccounts: { xrpl: 'rTest', hedera: '0.0.99' },
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1700000000.000' },
        createdAt: new Date().toISOString(),
      });
      const baas = {
        isRegistered: () => true,
        getBaasClient: () =>
          ({
            entities: {
              listByOwner: jest.fn(async () => ({ entities: Array.from(records.values()) })),
              get: jest.fn(async (id: string) => records.get(id) ?? null),
            },
          } as any),
      } as unknown as BaasService;
      const s = new EntitiesService(baas, '');
      const listed = (await s.list()).find((e) => e.entityId === entityId);
      expect(listed?.chain).toBe('hedera');
    });
  });
});

describe('EntitiesStoreService', () => {
  let store: EntitiesStoreService;
  beforeEach(() => {
    store = new EntitiesStoreService();
  });

  it('createToken returns a synthesised entityId and empty chainAccounts', () => {
    const out = store.createToken(tokenDto);
    expect(out.entityId).toMatch(/^local_token_/);
    expect(out.chainAccounts).toEqual({});
  });

  it('createAccount / createTopic / createAgent each produce typed records', () => {
    const a = store.createAccount(accountDto);
    const t = store.createTopic(topicDto);
    const g = store.createAgent(agentDto);
    expect(a.entityId).toMatch(/^local_account_/);
    expect(t.entityId).toMatch(/^local_topic_/);
    expect(g.entityId).toMatch(/^local_agent_/);
  });

  it('list filters by type', () => {
    store.createToken(tokenDto);
    store.createAccount(accountDto);
    store.createAgent(agentDto);
    expect(store.list()).toHaveLength(3);
    expect(store.list('token')).toHaveLength(1);
    expect(store.list('agent')).toHaveLength(1);
    expect(store.list('topic')).toHaveLength(0);
  });

  it('findOne returns undefined for missing entityId', () => {
    expect(store.findOne('absent')).toBeUndefined();
  });

  describe('ownership', () => {
    it('createToken with an owner records it on the stored entity', () => {
      const out = store.createToken(tokenDto, 'rUser1');
      expect(store.findOne(out.entityId)?.owner).toBe('rUser1');
    });

    it('createToken WITHOUT an owner stays app-owned (owner undefined)', () => {
      const out = store.createToken(tokenDto);
      expect(store.findOne(out.entityId)?.owner).toBeUndefined();
    });

    it('listForOwner returns app-owned ∪ own and hides another user', () => {
      const shared = store.createTopic(topicDto); // app-owned
      const mine = store.createToken(tokenDto, 'rUser1');
      const theirs = store.createAccount(accountDto, 'rUser2');

      const view = store.listForOwner('rUser1').map((e) => e.entityId);
      expect(view).toEqual(expect.arrayContaining([shared.entityId, mine.entityId]));
      expect(view).not.toContain(theirs.entityId);
    });

    it('listForOwner with no caller returns the full list (open / pre-login mode)', () => {
      store.createToken(tokenDto, 'rUser1');
      store.createAccount(accountDto, 'rUser2');
      expect(store.listForOwner()).toHaveLength(2);
    });

    it('listForOwner honours the type filter alongside the owner scope', () => {
      store.createToken(tokenDto, 'rUser1');
      store.createAccount(accountDto, 'rUser1');
      const tokensOnly = store.listForOwner('rUser1', 'token');
      expect(tokensOnly).toHaveLength(1);
      expect(tokensOnly[0].type).toBe('token');
    });

    it('remove drops an entity and returns true; false when absent', () => {
      const out = store.createToken(tokenDto, 'rUser1');
      expect(store.remove(out.entityId)).toBe(true);
      expect(store.findOne(out.entityId)).toBeUndefined();
      expect(store.remove('absent')).toBe(false);
    });
  });
});

describe('EntitiesController', () => {
  let controller: EntitiesController;
  let store: EntitiesStoreService;
  let mock: jest.Mocked<Partial<EntitiesService>>;

  // The CustomerSessionGuard puts the validated session on request.customer; a
  // logged-in caller carries a customerAddress, the open/pre-login request carries none.
  const reqWith = (customerAddress: string) => ({ customer: { customerAddress } }) as never;
  const reqWithBearer = (customerAddress: string, bearer: string) =>
    ({ customer: { customerAddress }, headers: { authorization: `Bearer ${bearer}` } }) as never;
  const noCustomer = {} as never;

  beforeEach(async () => {
    mock = {
      isClusterMode: jest.fn().mockReturnValue(false),
      createToken: jest.fn(),
      createAccount: jest.fn(),
      prepareCreateAccount: jest.fn(),
      finalizeCreateAccount: jest.fn(),
      prepareCreateToken: jest.fn(),
      finalizeCreateToken: jest.fn(),
      prepareCreateAgent: jest.fn(),
      finalizeCreateAgent: jest.fn(),
      createTopic: jest.fn(),
      createAgent: jest.fn(),
      list: jest.fn(),
      listForOwner: jest.fn(),
      findOne: jest.fn(),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [EntitiesController],
      providers: [
        EntitiesStoreService,
        { provide: EntitiesService, useValue: mock },
      ],
    }).compile();
    controller = module.get(EntitiesController);
    store = module.get(EntitiesStoreService);
  });

  describe('createToken', () => {
    it('in-memory mode: uses store', async () => {
      const out = await controller.createToken(tokenDto, noCustomer);
      expect(out.entityId).toMatch(/^local_token_/);
      expect(mock.createToken).not.toHaveBeenCalled();
    });

    it('cluster mode: proxies', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.createToken as jest.Mock).mockResolvedValue({ entityId: '0.0.1', chainAccounts: {} });
      const out = await controller.createToken(tokenDto, noCustomer);
      expect(mock.createToken).toHaveBeenCalledWith(tokenDto, undefined, undefined);
      expect(out.entityId).toBe('0.0.1');
    });

    it('SDK gap: ServiceUnavailable → in-memory fallback', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.createToken as jest.Mock).mockRejectedValue(new ServiceUnavailableException('gap'));
      const out = await controller.createToken(tokenDto, noCustomer);
      expect(out.entityId).toMatch(/^local_token_/);
    });

    it.each([
      ['pending', () => new sdk.OperationPendingError('still pending', 'op-9')],
      ['aborted', () => new sdk.OperationAbortedError('aborted', 'op-9')],
    ])('a %s cluster create is surfaced, never answered from the in-memory store', async (_state, error) => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      const thrown = error();
      (mock.createToken as jest.Mock).mockRejectedValue(thrown);
      const storeCreate = jest.spyOn(store, 'createToken');
      await expect(controller.createToken(tokenDto, noCustomer)).rejects.toBe(thrown);
      expect(storeCreate).not.toHaveBeenCalled();
    });

    it('cluster mode: forwards request.customer.customerAddress as the owner', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.createToken as jest.Mock).mockResolvedValue({ entityId: '0.0.1', chainAccounts: {} });
      await controller.createToken(tokenDto, reqWith('rUser1'));
      expect(mock.createToken).toHaveBeenCalledWith(tokenDto, 'rUser1', undefined);
    });

    it('in-memory mode: threads the owner into the store create', async () => {
      const out = await controller.createToken(tokenDto, reqWith('rUser1'));
      expect(store.findOne(out.entityId)?.owner).toBe('rUser1');
    });
  });

  describe('prepare-account / finalize-account (cluster-only, never synthetic)', () => {
    const prepareDto = { chain: 'xrpl', ruleRef, payerAccountId: 'rPayer' } as any;
    const finalizeDto = { entityId: 'ent_1', chain: 'xrpl' } as any;

    it('prepareAccount throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.prepareAccount(prepareDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.prepareCreateAccount).not.toHaveBeenCalled();
    });

    it('finalizeAccount throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.finalizeAccount(finalizeDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.finalizeCreateAccount).not.toHaveBeenCalled();
    });

    it('cluster mode: prepareAccount proxies to the service', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.prepareCreateAccount as jest.Mock).mockResolvedValue({
        entityId: 'ent_1',
        chain: 'xrpl',
        address: 'rEntity',
        reserveRequirement: '13',
        prepared: [],
      });
      const out = await controller.prepareAccount(prepareDto, noCustomer);
      expect(mock.prepareCreateAccount).toHaveBeenCalledWith(prepareDto, undefined, undefined);
      expect(out.entityId).toBe('ent_1');
    });

    it('cluster mode: prepareAccount forwards the customer bearer to the service', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.prepareCreateAccount as jest.Mock).mockResolvedValue({
        entityId: 'ent_1',
        chain: 'xrpl',
        address: 'rEntity',
        reserveRequirement: '13',
        prepared: [],
      });
      await controller.prepareAccount(prepareDto, reqWithBearer('rUser1', 'cust-jwt'));
      expect(mock.prepareCreateAccount).toHaveBeenCalledWith(prepareDto, 'cust-jwt', 'rUser1');
    });

    it('cluster mode: finalizeAccount proxies and returns the REAL account', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateAccount as jest.Mock).mockResolvedValue({
        entityId: 'ent_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAccount' },
      });
      const out = await controller.finalizeAccount(finalizeDto, noCustomer);
      expect(mock.finalizeCreateAccount).toHaveBeenCalledWith(finalizeDto, undefined, undefined);
      expect(out.chainAccounts.xrpl).toBe('rRealAccount');
    });

    it('cluster mode: finalizeAccount forwards the caller as the owner', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateAccount as jest.Mock).mockResolvedValue({
        entityId: 'ent_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAccount' },
      });
      await controller.finalizeAccount(finalizeDto, reqWith('rUser1'));
      expect(mock.finalizeCreateAccount).toHaveBeenCalledWith(finalizeDto, 'rUser1', undefined);
    });
  });

  describe('prepare-token / finalize-token (cluster-only, never synthetic)', () => {
    const prepareDto = {
      chain: 'xrpl',
      name: 'Test Token',
      symbol: 'TST',
      decimals: 8,
      initialSupply: '0',
      ruleRef,
      payerAccountId: 'rPayer',
    } as any;
    const finalizeDto = { entityId: 'tok_1', chain: 'xrpl' } as any;

    it('prepareToken throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.prepareToken(prepareDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.prepareCreateToken).not.toHaveBeenCalled();
    });

    it('finalizeToken throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.finalizeToken(finalizeDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.finalizeCreateToken).not.toHaveBeenCalled();
    });

    it('cluster mode: prepareToken proxies to the service', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.prepareCreateToken as jest.Mock).mockResolvedValue({
        entityId: 'tok_1',
        chain: 'xrpl',
        address: 'rTokenEntity',
        reserveRequirement: '13',
        prepared: [],
      });
      const out = await controller.prepareToken(prepareDto, noCustomer);
      expect(mock.prepareCreateToken).toHaveBeenCalledWith(prepareDto, undefined, undefined);
      expect(out.entityId).toBe('tok_1');
    });

    it('cluster mode: finalizeToken proxies and returns the REAL token', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateToken as jest.Mock).mockResolvedValue({
        entityId: 'tok_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealToken' },
      });
      const out = await controller.finalizeToken(finalizeDto, noCustomer);
      expect(mock.finalizeCreateToken).toHaveBeenCalledWith(finalizeDto, undefined, undefined);
      expect(out.chainAccounts.xrpl).toBe('rRealToken');
    });

    it('cluster mode: finalizeToken forwards the caller as the owner', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateToken as jest.Mock).mockResolvedValue({
        entityId: 'tok_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealToken' },
      });
      await controller.finalizeToken(finalizeDto, reqWith('rUser1'));
      expect(mock.finalizeCreateToken).toHaveBeenCalledWith(finalizeDto, 'rUser1', undefined);
    });
  });

  describe('prepare-agent / finalize-agent (cluster-only, never synthetic)', () => {
    const prepareDto = {
      primaryChain: 'xrpl',
      ruleRef,
      name: 'Alpha',
      payerAccountId: 'rPayer',
    } as any;
    const finalizeDto = { entityId: 'agt_1', chain: 'xrpl' } as any;

    it('prepareAgent throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.prepareAgent(prepareDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.prepareCreateAgent).not.toHaveBeenCalled();
    });

    it('finalizeAgent throws ServiceUnavailable off-cluster (no synthetic id)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(false);
      await expect(controller.finalizeAgent(finalizeDto, noCustomer)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(mock.finalizeCreateAgent).not.toHaveBeenCalled();
    });

    it('cluster mode: prepareAgent proxies to the service', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.prepareCreateAgent as jest.Mock).mockResolvedValue({
        entityId: 'agt_1',
        chain: 'xrpl',
        address: 'rAgentEntity',
        reserveRequirement: '13',
        prepared: [],
      });
      const out = await controller.prepareAgent(prepareDto, noCustomer);
      expect(mock.prepareCreateAgent).toHaveBeenCalledWith(prepareDto, undefined, undefined);
      expect(out.entityId).toBe('agt_1');
    });

    it('cluster mode: finalizeAgent proxies and returns the REAL agent', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateAgent as jest.Mock).mockResolvedValue({
        entityId: 'agt_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAgent' },
      });
      const out = await controller.finalizeAgent(finalizeDto, noCustomer);
      expect(mock.finalizeCreateAgent).toHaveBeenCalledWith(finalizeDto, undefined, undefined);
      expect(out.chainAccounts.xrpl).toBe('rRealAgent');
    });

    it('cluster mode: finalizeAgent forwards the caller as the owner', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.finalizeCreateAgent as jest.Mock).mockResolvedValue({
        entityId: 'agt_1',
        ruleRef,
        chainAccounts: { xrpl: 'rRealAgent' },
      });
      await controller.finalizeAgent(finalizeDto, reqWith('rUser1'));
      expect(mock.finalizeCreateAgent).toHaveBeenCalledWith(finalizeDto, 'rUser1', undefined);
    });
  });

  describe('list', () => {
    it('rejects invalid type query', async () => {
      await expect(controller.list(noCustomer, 'bogus')).rejects.toThrow(/invalid entity type/);
    });

    it('in-memory mode: returns store entities with count', async () => {
      store.createToken(tokenDto);
      const out = await controller.list(noCustomer);
      expect(out.count).toBe(1);
    });

    it('cluster mode: proxies to listForOwner with the caller + type', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.listForOwner as jest.Mock).mockResolvedValue([{ entityId: '0.0.1', type: 'token' } as any]);
      const out = await controller.list(reqWith('rUser1'), 'token');
      expect(mock.listForOwner).toHaveBeenCalledWith('rUser1', 'token', undefined);
      expect(out.count).toBe(1);
    });

    it('cluster mode: forwards undefined caller in open / pre-login mode (full list)', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.listForOwner as jest.Mock).mockResolvedValue([]);
      await controller.list(noCustomer);
      expect(mock.listForOwner).toHaveBeenCalledWith(undefined, undefined, undefined);
    });

    it('cluster mode: list forwards the customer bearer to listForOwner', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.listForOwner as jest.Mock).mockResolvedValue([]);
      await controller.list(reqWithBearer('rUser1', 'cust-jwt'), 'account');
      expect(mock.listForOwner).toHaveBeenCalledWith('rUser1', 'account', 'cust-jwt');
    });

    it('in-memory mode: owner-scopes via the store (own + app-owned, hides another user)', async () => {
      store.createToken(tokenDto, 'rUser1');
      store.createAccount(accountDto, 'rUser2');
      store.createTopic(topicDto); // app-owned / shared
      const out = await controller.list(reqWith('rUser1'));
      const owners = out.entities.map((e) => e.owner);
      // rUser1 sees their own + the shared one, not rUser2's.
      expect(out.count).toBe(2);
      expect(owners).toEqual(expect.arrayContaining(['rUser1', undefined]));
      expect(owners).not.toContain('rUser2');
    });
  });

  describe('findOne', () => {
    it('in-memory mode: 404 on missing', async () => {
      await expect(controller.findOne('absent')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('cluster mode: 404 when the host does not show the entity to the caller', async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.findOne as jest.Mock).mockResolvedValue(null);
      await expect(controller.findOne('absent', 'Bearer cust-jwt')).rejects.toBeInstanceOf(NotFoundException);
    });

    it("cluster mode: reads with the caller's bearer and returns the entity", async () => {
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.findOne as jest.Mock).mockResolvedValue({ entityId: '0.0.1', type: 'token' });
      const out = await controller.findOne('0.0.1', 'Bearer cust-jwt');
      expect(out.entityId).toBe('0.0.1');
      expect(mock.findOne).toHaveBeenCalledWith('0.0.1', 'cust-jwt');
    });

    it('cluster mode: a cluster failure is never answered from the shared in-memory store', async () => {
      const local = store.createToken(tokenDto, 'rSomeoneElse');
      (mock.isClusterMode as jest.Mock).mockReturnValue(true);
      (mock.findOne as jest.Mock).mockRejectedValue(new ServiceUnavailableException('cluster down'));
      await expect(controller.findOne(local.entityId, 'Bearer cust-jwt')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});
