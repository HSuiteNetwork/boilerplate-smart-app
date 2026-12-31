import {
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { join } from 'node:path';
import type { BaasClient } from '@hsuite/smart-engines-sdk';
import { BaasService } from '../../services/baas.service';
import { createUnderIntent } from '../../common/creation-intent';
import { requireProduct } from '../../common/create-outcome';
import { EntityOwnershipRegistry } from './entity-ownership-registry';
import {
  CreateAccountEntityDto,
  CreateAgentEntityDto,
  CreateTokenEntityDto,
  CreateTopicEntityDto,
  EntityCreationResult,
  EntityInfo,
  EntitySecurityMode,
  EntityType,
  FinalizeCreateAccountDto,
  FinalizeCreateAgentDto,
  FinalizeCreateEntityDto,
  FinalizeCreateTokenDto,
  PrepareCreateAccountDto,
  PrepareCreateAgentDto,
  PrepareCreateTokenDto,
  PrepareCreateTopicDto,
  PreparedAccountCreation,
  PreparedAgentCreation,
  PreparedEntityCreation,
  PreparedTokenCreation,
  RuleRef,
} from './entities.dto';

/** The app pays for this customer's platform-paid write. */
const SPONSORED = { sponsorCustomerWrite: true } as const;

/** Sponsor a relayed customer's platform-paid write; the app's own write needs nothing. */
function sponsoredFor(customerToken: string | undefined): typeof SPONSORED | undefined {
  return customerToken ? SPONSORED : undefined;
}

/**
 * SDK-backed Entities service (cluster mode).
 *
 * Wraps the typed `BaasClient.entities.*` sub-client via the shared
 * `BaasService`. When the smart-app is not cluster-registered, methods throw
 * `ServiceUnavailableException`; the controller falls through to
 * `EntitiesStoreService`.
 */
@Injectable()
export class EntitiesService {
  private readonly logger = new Logger(EntitiesService.name);

  private readonly ownership: EntityOwnershipRegistry;

  constructor(
    private readonly baas: BaasService,
    @Optional() persistPath?: string,
  ) {
    const resolved = persistPath ?? join(process.cwd(), '.agent-templates.json');
    this.ownership = new EntityOwnershipRegistry(resolved);
  }

  isClusterMode(): boolean {
    return this.baas.isRegistered() && Boolean(this.baas.getBaasClient()?.entities);
  }

  /** Boundary cast helper: app DTOs pass through to the SDK unchanged. */
  private toSdk<T>(value: unknown): T {
    return value as T;
  }

  /**
   * Run a typed `entities.*` op with the standard registered-guard + error
   * attribution. The callback receives the real typed sub-client, so method
   * names are checked against the installed SDK. With `customerToken` the
   * sub-client acts for that customer ({@link BaasService.forCustomer}, which
   * is a 401 without one); without it, as the app itself. The callback's
   * result is the method's result, so a create that returns the SDK's
   * `Product | AdmittedOperation` union must narrow it ({@link requireProduct})
   * before it type-checks here.
   */
  private async entityOp<T>(
    label: string,
    op: (entities: BaasClient['entities']) => Promise<T>,
    customerToken?: string,
  ): Promise<T> {
    if (!this.isClusterMode()) {
      throw new ServiceUnavailableException(
        'cluster entities surface unavailable; falling back to in-memory store',
      );
    }
    const entities = customerToken
      ? this.baas.forCustomer(customerToken).entities
      : this.baas.getBaasClient()!.entities;
    try {
      return await op(entities);
    } catch (error) {
      this.logger.warn(`${label} error: ${(error as Error).message}`);
      throw error;
    }
  }

  /**
   * Upper bound on a single cluster create/prepare/finalize call. A waited
   * create (SDK 12) gives up first: its own budget (`waitTimeoutMs`, 120 s by
   * default) throws `OperationPendingError` with the `operationId`, which the
   * filter answers as 202. This deadline is the backstop for a call that never
   * gets that far.
   */
  private static readonly CLUSTER_OP_TIMEOUT_MS = 175_000;

  /** Race a cluster op against a deadline; on timeout throw `GatewayTimeoutException`. */
  private async withTimeout<T>(label: string, op: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new GatewayTimeoutException(
              `${label} timed out after ${EntitiesService.CLUSTER_OP_TIMEOUT_MS}ms — the cluster ` +
                'did not respond in time. The on-chain creation may still settle; re-check the ' +
                'entity list before retrying so you do not double-create.',
            ),
          ),
        EntitiesService.CLUSTER_OP_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([op(), deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ── Entity creates ────────────────────────────────────────────────────────
  //
  // Every create the host serves — the single-shot `createToken` /
  // `createAccount` / `createTopic` / `createAgent` and the two-phase
  // `prepare-create` / `execute-create` — admits only an APP-OWNER principal
  // (`@PlatformPaidWrite` → `AppAuthorityGuard`): under the customer's
  // own bearer it is a 403. With a customer token each one rides that
  // customer's `forCustomer` view, which keeps the app's session in
  // `Authorization` and vouches for the customer (`X-Customer-Session-Claim`);
  // the platform-paid ones also say the app sponsors that customer
  // (`SPONSORED` → `X-Platform-Paid-Sponsor: app`), and the
  // host bills the app for them. An agent create also carries the
  // creation intent the customer's wallet signed, which
  // makes the agent theirs on the host; it is checked here before anything is
  // sent (`createUnderIntent`). Without a customer token the create is the
  // app's own, on the app's client.
  //
  // The single-shot creates say `platformPaid: true`: the quorum signs and the
  // app is billed. Since SDK 15 a Hedera account or topic has no such create:
  // the wallet that creates it pays, through prepare / finalize.
  //
  // SDK 12: where the host admits a create asynchronously (hedera single-shot,
  // every xrpl prepare / execute) the SDK waits for the operation's outcome by
  // default and resolves the same product the synchronous call did. The return
  // type is still `Product | AdmittedOperation`, so each call narrows it with
  // `requireProduct`. A wait can also throw `OperationPendingError` (budget
  // spent, ceremony still running: 202 with the `operationId`) or
  // `OperationAbortedError` (the journal recorded an abort: 409). Neither is a
  // plain failure, and neither falls back to the in-memory store.

  /**
   * XRPL, Solana and Stellar have no single-shot create, and Hedera has one for
   * tokens only: a wallet pays, and the SDK refuses `platformPaid` there before
   * any call. Name the two-phase routes here instead.
   */
  private refusePayerFundedSingleShot(entity: 'token' | 'account' | 'topic', chain: string): void {
    if (chain === 'xrpl' || chain === 'solana' || chain === 'stellar' || (chain === 'hedera' && entity !== 'token')) {
      throw new BadRequestException(
        `chain=${chain} has no single-shot ${entity} create: a wallet pays for it on ${chain}. ` +
          `Use POST /entities/prepare-${entity}, sign the returned funding tx with the paying wallet, ` +
          `then POST /entities/finalize-${entity}.`,
      );
    }
  }

  /** Single-shot token create. XRPL, Solana and Stellar tokens use prepare/finalize. */
  async createToken(
    dto: CreateTokenEntityDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    this.refusePayerFundedSingleShot('token', dto.chain);
    const result = await this.entityOp<EntityCreationResult>(
      'entities.createToken',
      (e) =>
        this.withTimeout('entities.createToken', async () =>
          requireProduct(
            await e.createToken(this.toSdk({ ...dto, platformPaid: true }), sponsoredFor(customerToken)),
          ),
        ),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /** Single-shot account create. XRPL, Hedera, Solana and Stellar accounts use prepare/finalize. */
  async createAccount(
    dto: CreateAccountEntityDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    this.refusePayerFundedSingleShot('account', dto.chain);
    const result = await this.entityOp<EntityCreationResult>(
      'entities.createAccount',
      (e) =>
        this.withTimeout('entities.createAccount', async () =>
          requireProduct(
            await e.createAccount(this.toSdk({ ...dto, platformPaid: true }), sponsoredFor(customerToken)),
          ),
        ),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /** PREPARE half of the end-user-pays account-create flow (platform-paid, so sponsored). */
  async prepareCreateAccount(
    dto: PrepareCreateAccountDto,
    customerToken?: string,
  ): Promise<PreparedAccountCreation> {
    return this.entityOp(
      'entities.prepareCreateAccount',
      (e) =>
        this.withTimeout('entities.prepareCreateAccount', async () =>
          requireProduct(await e.prepareCreateAccount(
            this.toSdk({
              chain: dto.chain,
              ruleRef: dto.ruleRef,
              payerAccountId: dto.payerAccountId,
              appOwnerPublicKey: dto.appOwnerPublicKey,
            }),
            sponsoredFor(customerToken),
          )),
        ),
      customerToken,
    );
  }

  /**
   * FINALIZE half of the end-user-pays account-create flow. `execute-create`
   * is claim-tier, not platform-paid: the customer view vouches, nobody
   * sponsors. The host's execute DTO has no `appOwnerPublicKey` (the prepare
   * bound it), so the DTO's copy is not sent.
   */
  async finalizeCreateAccount(
    dto: FinalizeCreateAccountDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    const result = await this.entityOp<EntityCreationResult>(
      'entities.executeCreateAccount',
      (e) =>
        this.withTimeout('entities.executeCreateAccount', async () =>
          requireProduct(await e.executeCreateAccount(
            this.toSdk({
              entityId: dto.entityId,
              chain: dto.chain,
              signedFundingBlob: dto.signedFundingBlob,
              createTxId: dto.createTxId,
            }),
          )),
        ),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /**
   * PREPARE half of the end-user-pays token-create flow. The SDK sends the
   * descriptive fields in `metadata`, the only place the host's
   * `PrepareCreateDto` reads them from.
   */
  async prepareCreateToken(
    dto: PrepareCreateTokenDto,
    customerToken?: string,
  ): Promise<PreparedTokenCreation> {
    return this.entityOp(
      'entities.prepareCreateToken',
      (e) =>
        this.withTimeout('entities.prepareCreateToken', async () =>
          requireProduct(await e.prepareCreateToken(
            this.toSdk({
              chain: dto.chain,
              name: dto.name,
              symbol: dto.symbol,
              decimals: dto.decimals,
              initialSupply: dto.initialSupply,
              ruleRef: dto.ruleRef,
              memo: dto.memo,
              payerAccountId: dto.payerAccountId,
            }),
            sponsoredFor(customerToken),
          )),
        ),
      customerToken,
    );
  }

  /** FINALIZE half of the end-user-pays token-create flow (the account finalize, for a token). */
  async finalizeCreateToken(
    dto: FinalizeCreateTokenDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    const result = await this.entityOp<EntityCreationResult>(
      'entities.executeCreateToken',
      (e) =>
        this.withTimeout('entities.executeCreateToken', async () =>
          requireProduct(await e.executeCreateToken(
            this.toSdk({
              entityId: dto.entityId,
              chain: dto.chain,
              signedFundingBlob: dto.signedFundingBlob,
            }),
          )),
        ),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /** PREPARE half of the end-user-pays agent-create flow. */
  async prepareCreateAgent(
    dto: PrepareCreateAgentDto,
    customerToken?: string,
  ): Promise<PreparedAgentCreation> {
    const req = this.toSdk<Parameters<BaasClient['entities']['prepareCreateAgent']>[0]>({
      primaryChain: dto.primaryChain,
      ruleRef: dto.ruleRef,
      name: dto.name,
      agentType: dto.agentType,
      payerAccountId: dto.payerAccountId,
      ...(dto.creationIntent ? { creationIntent: dto.creationIntent } : {}),
      ...(dto.rulesConfig ? { rulesConfig: dto.rulesConfig } : {}),
      ...(dto.capabilities ? { capabilities: dto.capabilities } : {}),
    });
    const prepare = () =>
      this.entityOp<PreparedAgentCreation>(
        'entities.prepareCreateAgent',
        (e) =>
          this.withTimeout('entities.prepareCreateAgent', async () =>
            requireProduct(await e.prepareCreateAgent(req, sponsoredFor(customerToken))),
          ),
        customerToken,
      );
    // A customer's agent is theirs only under the intent their wallet signed.
    return customerToken ? createUnderIntent(dto.creationIntent, prepare) : prepare();
  }

  /** FINALIZE half of the end-user-pays agent-create flow. */
  async finalizeCreateAgent(
    dto: FinalizeCreateAgentDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    const result = await this.entityOp<EntityCreationResult>(
      'entities.executeCreateAgent',
      (e) =>
        this.withTimeout('entities.executeCreateAgent', async () =>
          requireProduct(await e.executeCreateAgent(
            this.toSdk({
              entityId: dto.entityId,
              chain: dto.chain,
              signedFundingBlob: dto.signedFundingBlob,
              createTxId: dto.createTxId,
            }),
          )),
        ),
      customerToken,
    );
    // The SDK resolves a finalized agent only with its registry `agentId`; a
    // result without one throws `OperationResultInvalidError` (a 502 here). So
    // record the SDK's agentId and never fall back to the entityId.
    return this.recordOwnership(result, owner);
  }

  /** PREPARE half of the end-user-pays topic create (Hedera; platform-paid, so sponsored). */
  async prepareCreateTopic(dto: PrepareCreateTopicDto, customerToken?: string): Promise<PreparedEntityCreation> {
    return this.entityOp(
      'entities.prepareCreateTopic',
      (e) =>
        this.withTimeout('entities.prepareCreateTopic', async () =>
          requireProduct(await e.prepareCreateTopic(this.toSdk(dto), sponsoredFor(customerToken))),
        ),
      customerToken,
    );
  }

  /** FINALIZE half of the end-user-pays topic create; see {@link finalizeCreateAccount}. */
  async finalizeCreateTopic(
    dto: FinalizeCreateEntityDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    const result = await this.entityOp<EntityCreationResult>(
      'entities.executeCreateTopic',
      (e) =>
        this.withTimeout('entities.executeCreateTopic', async () =>
          requireProduct(await e.executeCreateTopic(
            this.toSdk({
              entityId: dto.entityId,
              chain: dto.chain,
              signedFundingBlob: dto.signedFundingBlob,
              createTxId: dto.createTxId,
            }),
          )),
        ),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /** Single-shot topic create. Hedera topics use prepare/finalize. */
  async createTopic(
    dto: CreateTopicEntityDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    this.refusePayerFundedSingleShot('topic', dto.chain);
    const result = await this.entityOp<EntityCreationResult>(
      'entities.createTopic',
      async (e) =>
        requireProduct(await e.createTopic(this.toSdk({ ...dto, platformPaid: true }), sponsoredFor(customerToken))),
      customerToken,
    );
    return this.recordOwnership(result, owner);
  }

  /** Single-shot agent create (always platform-paid on the host). */
  async createAgent(
    dto: CreateAgentEntityDto,
    owner?: string,
    customerToken?: string,
  ): Promise<EntityCreationResult> {
    const create = () =>
      this.entityOp<EntityCreationResult>(
        'entities.createAgent',
        (e) => e.createAgent(this.toSdk(dto), sponsoredFor(customerToken)),
        customerToken,
      );
    const result = customerToken ? await createUnderIntent(dto.creationIntent, create) : await create();
    return this.recordOwnership(result, owner, result.entityId);
  }

  /** Record `owner` and the executable `agentId` for a newly created entity. */
  private recordOwnership<T extends { entityId: string; agentId?: string }>(
    result: T,
    owner?: string,
    fallbackAgentId?: string,
  ): T {
    if (!result?.entityId) return result;
    if (owner) this.ownership.setOwner(result.entityId, owner);
    const agentId = result.agentId ?? fallbackAgentId;
    if (agentId) this.ownership.setAgentId(result.entityId, agentId);
    return result;
  }

  /** Normalize a raw cluster `EntityInfo` into this app's DTO shape. */
  private clusterToApp(raw: unknown): EntityInfo {
    const r = raw as Record<string, unknown>;
    const ruleRef = (r.ruleRef as RuleRef | undefined) ?? undefined;
    const chainAccounts = Object.fromEntries(
      Object.entries((r.chainAccounts as Record<string, string> | undefined) ?? {}).filter(
        ([_, v]) => typeof v === 'string' && v.length > 0,
      ),
    );
    const accountChains = Object.keys(chainAccounts);
    const chain =
      (r.chain as string | undefined) ??
      (ruleRef?.chain && chainAccounts[ruleRef.chain] ? ruleRef.chain : undefined) ??
      (accountChains.length === 1 ? accountChains[0] : undefined) ??
      ruleRef?.chain ??
      accountChains[0] ??
      '';

    this.logger.debug(
      `clusterToApp entity=${r.entityId} raw.chain=${r.chain} ruleRef.chain=${ruleRef?.chain} chainAccounts=${JSON.stringify(chainAccounts)} normalized.chain=${chain}`,
    );

    let createdAt: string | undefined;
    const rawCreatedAt = r.createdAt;
    if (typeof rawCreatedAt === 'number') {
      createdAt = rawCreatedAt > 0 ? new Date(rawCreatedAt).toISOString() : undefined;
    } else if (typeof rawCreatedAt === 'string') {
      createdAt = rawCreatedAt && rawCreatedAt !== '1970-01-01T00:00:00.000Z' ? rawCreatedAt : undefined;
    }

    // The host now resolves partial-vs-full from the account's rule
    // (`canonicalRule.defaultSecurity`) and surfaces the resolved value on entity
    // reads. Pass it through verbatim — do NOT re-derive it from templates.
    const securityMode =
      r.securityMode === 'partial' || r.securityMode === 'full'
        ? (r.securityMode as EntitySecurityMode)
        : undefined;

    return {
      ...(r as object),
      type: ((r.type ?? r.entityType) as EntityType | undefined) ?? ('agent' as EntityType),
      chain,
      owner: (r.owner as string | undefined) ?? (r.ownerWallet as string | undefined),
      ruleRef,
      chainAccounts,
      createdAt,
      securityMode,
    } as EntityInfo;
  }

  /** Merge the recorded owner and agentId onto an EntityInfo. */
  private mergeOwnership(info: EntityInfo): EntityInfo {
    const ownedAgentId = this.ownership.getAgentId(info.entityId);
    const clusterAgentId = info.agentId;
    const implicitAgentId = info.type === 'agent' ? info.entityId : undefined;
    this.logger.debug(
      `mergeOwnership entity=${info.entityId} type=${info.type} ownedAgentId=${ownedAgentId} clusterAgentId=${clusterAgentId}`,
    );
    return {
      ...info,
      owner: this.ownership.getOwner(info.entityId) ?? info.owner,
      agentId: ownedAgentId ?? clusterAgentId ?? implicitAgentId,
    };
  }

  /** Internal unfiltered list with ownership merged on. */
  async list(type?: EntityType): Promise<EntityInfo[]> {
    const result = await this.entityOp<unknown>('entities.listByOwner', (e) =>
      e.listByOwner(type ? this.toSdk({ type }) : undefined),
    );
    this.logger.debug(`entities.listByOwner raw: ${JSON.stringify(result)}`);
    const typed = result as { entities: unknown[] };
    return (typed.entities ?? [])
      .map((raw) => this.mergeOwnership(this.clusterToApp(raw)))
      .filter((e) => !this.ownership.isDeleted(e.entityId));
  }

  /**
   * Owner-scoped list for the HTTP surface. With a customer token the list is
   * read AS that customer: the host resolves the reader from the forwarded
   * customer session (`resolveReadOwner`), never from a query parameter.
   */
  async listForOwner(caller?: string, type?: EntityType, customerToken?: string): Promise<EntityInfo[]> {
    if (customerToken && caller) {
      const raw = await this.entityOp<{ entities?: unknown[] }>(
        'entities.listByOwner',
        (e) => e.listByOwner(type ? this.toSdk({ type }) : undefined),
        customerToken,
      );
      this.logger.debug(`listForOwner raw for owner=${caller}: ${JSON.stringify(raw)}`);
      return (raw.entities ?? [])
        .map((r) => this.mergeOwnership(this.clusterToApp(r)))
        .filter((e) => !this.ownership.isDeleted(e.entityId));
    }
    const all = await this.list(type);
    if (!this.isClusterMode() || !caller) return all;
    return all.filter((e) => e.owner === undefined || e.owner === caller);
  }

  /**
   * One entity, read AS the calling customer: the host
   * scopes `GET /entities/:id` to the reader, so an entity owned by anyone else
   * answers 404, exactly like an unknown id — `null` here. With no customer
   * token this is a 401, never a read with the app's own authority (the app's
   * wallet owns the app's entities, which a customer must not reach this way).
   */
  async findOne(entityId: string, customerToken: string | undefined): Promise<EntityInfo | null> {
    if (this.ownership.isDeleted(entityId)) return null;
    if (!this.isClusterMode()) {
      throw new ServiceUnavailableException(
        'cluster entities surface unavailable; falling back to in-memory store',
      );
    }
    const entities = this.baas.forCustomer(customerToken).entities;
    let raw: unknown;
    try {
      raw = await entities.get(entityId);
    } catch (error) {
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode === 404) return null;
      this.logger.warn(`entities.get error: ${(error as Error).message}`);
      throw error;
    }
    this.logger.debug(`entities.get raw for ${entityId}: ${JSON.stringify(raw)}`);
    const found = raw ? this.clusterToApp(raw) : null;
    return found ? this.mergeOwnership(found) : found;
  }

  /**
   * Delete an entity, with an optional ownership gate. When a customer token is
   * available the deletion is forwarded to the smart-host, which tombstones the
   * entity in the cross-cluster `entity_registry` index (the on-chain account
   * is never destroyed). The host delete is authoritative and FAIL-LOUD: any
   * failure other than a 404 (already absent upstream) propagates to the
   * caller instead of being masked by a local-only tombstone — a silent local
   * tombstone is exactly how "deleted" entities kept resurfacing on other
   * pages/clusters while this instance pretended the delete succeeded. The
   * app-side ownership record is tombstoned only once the host has confirmed.
   * Returns true when the caller owns the entity and the delete stuck.
   */
  async remove(entityId: string, caller?: string, customerToken?: string, force = false): Promise<boolean> {
    const info = await this.findOne(entityId, customerToken);
    if (!info) return false;

    if (this.isClusterMode() && caller && info.owner !== caller) {
      return false;
    }

    if (this.isClusterMode() && customerToken) {
      try {
        // Delete is principal-tier: the host acts as the bearer's wallet, so it
        // goes out under the customer's own session token (`onBehalfOf`). `force` tells
        // the host to delete even a funded account (the on-chain account
        // survives; it is just detached from the API/signing routes). Without
        // it the host 409s a funded account ("withdraw first").
        await this.baas
          .forCustomer(customerToken)
          .entities.delete(entityId, force ? { force: true } : undefined, { onBehalfOf: customerToken });
        this.logger.log(`entity ${entityId} deleted on host for owner ${caller ?? '<app>'}`);
      } catch (error) {
        const statusCode = (error as { statusCode?: number }).statusCode;
        // If the host already has no record, treat it as success locally.
        if (statusCode === 404) {
          this.logger.warn(`entity ${entityId} already absent on host; tombstoning locally`);
        } else {
          this.logger.error(
            `host delete for ${entityId} failed (${(error as Error).message}); surfacing to caller`,
          );
          throw error;
        }
      }
    }

    this.ownership.markDeleted(entityId);
    this.logger.log(`entity ${entityId} tombstoned for owner ${caller ?? '<app>'}`);
    return true;
  }
}
