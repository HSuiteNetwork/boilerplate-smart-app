import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';

/** One entity's ownership record. Entities have NO pause concept (unlike functions). */
type OwnershipRecord = {
  /** The wallet that created it via the Entities tab. Absent → app-owned/shared. */
  owner?: string;
  /**
   * The executable agent id minted by the cluster for agent-type entities. Kept
   * even for app-owned/shared agents so the UI can load certification/proof.
   */
  agentId?: string;
  /**
   * App-side tombstone, kept for read-your-own-delete consistency on this
   * instance. The authoritative delete is the smart-host's `entity_registry`
   * tombstone (DELETE /api/v3/baas/entities/:id, replicated cross-cluster);
   * this flag only bridges the replication window and the no-token paths.
   */
  deleted?: boolean;
};

/**
 * Two-tier ownership registry for smart-ENTITIES, mirroring
 * {@link import('../../services/function-ownership-registry').FunctionOwnershipRegistry}'s
 * per-app persistence: a single sibling JSON file beside the EntitiesService's
 * already-resolved `persistPath`, an EMPTY persist path disabling persistence
 * (used in tests), and an in-memory memo loaded lazily from disk.
 *
 * App-created entities are SHARED — no record here means `owner === undefined`
 * (app-owned, visible to everyone, NOT user-manageable). An entity a user creates
 * via the Entities tab gets an owner record keyed by `entityId → { owner }`; only
 * that owner may finalize its draft here. The HOST decides what each user sees and
 * owns; this record only fills in an owner the host does not name.
 *
 * Unlike the function registry there is NO `paused` flag: entities are visibility
 * (and optionally delete-) scoped only, never paused/resumed.
 *
 * Constructed INTERNALLY by {@link import('./entities.service').EntitiesService}
 * (no module wiring) with that service's already-resolved `persistPath`, so the
 * on-disk semantics match and tests with an empty path still work. Writes are
 * best-effort (warn on failure) — a lost write just means the entity reverts to
 * app-owned/shared, never a crash.
 */
export class EntityOwnershipRegistry {
  private readonly logger = new Logger(EntityOwnershipRegistry.name);

  /** Memoised entityId → record, loaded lazily from disk on first access. */
  private memo: Map<string, OwnershipRecord> | null = null;

  constructor(
    /** On-disk persistence path (empty disables persistence — used in tests). */
    private readonly persistPath: string,
  ) {}

  /** Sibling persistence file for the ownership map (empty disables persistence). */
  private ownershipPath(): string {
    if (!this.persistPath) return '';
    return join(dirname(this.persistPath), '.entities-ownership.json');
  }

  /** The in-memory memo, hydrated from disk on first access (best-effort). */
  private map(): Map<string, OwnershipRecord> {
    if (this.memo) return this.memo;
    const memo = new Map<string, OwnershipRecord>();
    const path = this.ownershipPath();
    try {
      if (path && existsSync(path)) {
        const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, OwnershipRecord>;
        for (const [id, rec] of Object.entries(raw)) {
          if (rec?.owner || rec?.agentId || rec?.deleted)
            memo.set(id, { owner: rec.owner, agentId: rec.agentId, deleted: rec.deleted });
        }
      }
    } catch {
      /* unreadable/corrupt → start empty; the next write overwrites it */
    }
    this.memo = memo;
    return memo;
  }

  /** Best-effort write of the whole ownership map. */
  private persist(): void {
    const path = this.ownershipPath();
    if (!path) return;
    try {
      const out: Record<string, OwnershipRecord> = {};
      for (const [id, rec] of this.map()) out[id] = rec;
      writeFileSync(path, JSON.stringify(out, null, 2));
    } catch (err) {
      this.logger.warn(`could not persist entity ownership (${(err as Error).message}) — reverts to app-owned`);
    }
  }

  /**
   * Record `owner` as the user who created `entityId`. The first owner stays:
   * a later call never reassigns the entity. Preserves any existing agentId.
   */
  setOwner(entityId: string, owner: string): void {
    const map = this.map();
    const existing = map.get(entityId);
    if (existing?.owner) return;
    map.set(entityId, { ...existing, owner });
    this.persist();
  }

  /** The recorded owner of `entityId`, or `undefined` when app-owned/shared. */
  getOwner(entityId: string): string | undefined {
    return this.map().get(entityId)?.owner;
  }

  /**
   * Record the executable `agentId` minted for an agent-type entity. Kept even
   * when the entity is app-owned/shared so the UI can load certification/proof.
   * Preserves any existing owner record.
   */
  setAgentId(entityId: string, agentId: string): void {
    const map = this.map();
    const existing = map.get(entityId);
    map.set(entityId, { ...existing, agentId });
    this.persist();
  }

  /** The recorded executable agent id for `entityId`, if any. */
  getAgentId(entityId: string): string | undefined {
    return this.map().get(entityId)?.agentId;
  }

  /** Drop the ownership record for `entityId` (called after a successful delete). */
  delete(entityId: string): void {
    const map = this.map();
    if (map.delete(entityId)) this.persist();
  }

  /** Mark `entityId` as locally deleted (host has no DELETE endpoint yet). */
  markDeleted(entityId: string): void {
    const map = this.map();
    const existing = map.get(entityId);
    map.set(entityId, { ...existing, deleted: true });
    this.persist();
  }

  /** Check whether `entityId` has been locally tombstoned. */
  isDeleted(entityId: string): boolean {
    return this.map().get(entityId)?.deleted === true;
  }
}
