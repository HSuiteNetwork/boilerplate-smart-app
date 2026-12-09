import { Injectable, Logger } from '@nestjs/common';
import {
  CreateAccountEntityDto,
  CreateAgentEntityDto,
  CreateTokenEntityDto,
  CreateTopicEntityDto,
  EntityCreationResult,
  EntityInfo,
  EntityType,
  RuleRef,
} from './entities.dto';

/**
 * In-memory Entities store for fork-and-run mode.
 *
 * Mirrors `BaasStoreService` / `RulesStoreService`. The cluster path
 * synthesises real on-chain accounts (token IDs, account IDs, topic IDs);
 * this fallback emits deterministic local pseudo-IDs (`local_entity_<seq>`)
 * and an empty `chainAccounts` map so the wire shape stays stable for the
 * frontend.
 *
 * Per AGENTS.md, this duality is core to the boilerplate's fork-and-run
 * property — do not remove thinking it's dead code.
 */
@Injectable()
export class EntitiesStoreService {
  private readonly logger = new Logger(EntitiesStoreService.name);
  private readonly entities = new Map<string, EntityInfo>();
  private seq = 0;

  private nextId(prefix: string): string {
    this.seq += 1;
    return `local_${prefix}_${Date.now()}_${this.seq}`;
  }

  private record(
    type: EntityType,
    chain: string,
    ruleRef?: RuleRef,
    metadata?: Record<string, unknown>,
    /** Creator wallet → OWNED by them; omitted → app-owned/shared. */
    owner?: string,
  ): EntityInfo {
    const entityId = this.nextId(type);
    const info: EntityInfo = {
      entityId,
      type,
      chain,
      chainAccounts: {},
      ruleRef,
      createdAt: new Date().toISOString(),
      metadata,
      owner,
    };
    this.entities.set(entityId, info);
    return info;
  }

  createToken(dto: CreateTokenEntityDto, owner?: string): EntityCreationResult {
    const info = this.record('token', dto.chain, dto.ruleRef, {
      name: dto.name,
      symbol: dto.symbol,
      decimals: dto.decimals,
      initialSupply: dto.initialSupply,
      memo: dto.memo,
    }, owner);
    this.logger.debug(`entities.createToken ${dto.symbol} → ${info.entityId}`);
    return { entityId: info.entityId, chainAccounts: info.chainAccounts };
  }

  createAccount(dto: CreateAccountEntityDto, owner?: string): EntityCreationResult {
    const info = this.record('account', dto.chain, dto.ruleRef, {
      initialBalance: dto.initialBalance,
      publicKey: dto.publicKey,
    }, owner);
    return { entityId: info.entityId, chainAccounts: info.chainAccounts };
  }

  createTopic(dto: CreateTopicEntityDto, owner?: string): EntityCreationResult {
    const info = this.record('topic', dto.chain, dto.ruleRef, { memo: dto.memo }, owner);
    return { entityId: info.entityId, chainAccounts: info.chainAccounts };
  }

  createAgent(dto: CreateAgentEntityDto, owner?: string): EntityCreationResult {
    const info = this.record('agent', dto.primaryChain, dto.ruleRef, {
      name: dto.name,
      agentType: dto.agentType,
    }, owner);
    return { entityId: info.entityId, chainAccounts: info.chainAccounts };
  }

  /**
   * Unfiltered list (optionally by type) — every entity the store knows about,
   * carrying its recorded `owner`. Owner-scoping for the HTTP surface is done by
   * {@link listForOwner}; this stays unfiltered so other call sites see all.
   */
  list(type?: EntityType): EntityInfo[] {
    const all = Array.from(this.entities.values());
    return type ? all.filter((e) => e.type === type) : all;
  }

  /**
   * Owner-scoped list for the in-memory HTTP surface. A missing caller (pre-login
   * open mode) returns the full list — preserving today's fork-and-run behavior.
   * With a caller, returns only app-owned/shared (`owner === undefined`) entities
   * plus the caller's OWN; another user's entities are hidden.
   */
  listForOwner(caller?: string, type?: EntityType): EntityInfo[] {
    const all = this.list(type);
    if (!caller) return all;
    return all.filter((e) => e.owner === undefined || e.owner === caller);
  }

  findOne(entityId: string): EntityInfo | undefined {
    return this.entities.get(entityId);
  }

  /** Drop an entity (best-effort) — returns true when it existed. */
  remove(entityId: string): boolean {
    return this.entities.delete(entityId);
  }
}
