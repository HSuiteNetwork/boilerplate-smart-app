import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Logger } from '@nestjs/common';

/**
 * One function's fallback owner + declared input schema. There is no local
 * pause flag: the host owns pause and refuses a paused function's
 * invokes itself, after its owner gate; a `paused` key in an older file is
 * dropped on load.
 */
type OwnershipRecord = {
  /** The wallet that deployed it via the Functions tab (fallback when the host reports no owner). */
  owner?: string;
  /** Optional typed input schema declared at deploy time (opaque here; the dapp
   *  renders it as dropdowns/typed fields). Kept in this sidecar because the
   *  cluster function model has no such field. */
  paramSchema?: unknown[];
};

/**
 * App-local ownership sidecar for smart-FUNCTIONS: a single sibling JSON file
 * beside the FunctionsService's already-resolved `persistPath`, an EMPTY
 * persist path disabling persistence (used in tests), and an in-memory memo
 * loaded lazily from disk.
 *
 * It is NOT the authority on who may touch a function. In cluster mode every
 * call goes to the host AS the calling customer, and the host enforces
 * ownership from its own `deployingCustomer` record. This
 * registry only adds a refusal on top (a recorded owner that is not the
 * caller), supplies the owner when the host does not report one, and keeps the
 * declared param schema the host has no field for.
 * An id with no record grants nothing: the host still decides.
 *
 * Constructed INTERNALLY by {@link FunctionsService} (no module wiring) with
 * that service's already-resolved `persistPath`, so the on-disk semantics match
 * and tests with an empty path still work. Writes are best-effort (warn on
 * failure) — a lost write only loses a fallback owner or schema, never a crash.
 */
export class FunctionOwnershipRegistry {
  private readonly logger = new Logger(FunctionOwnershipRegistry.name);

  /** Memoised functionId → record, loaded lazily from disk on first access. */
  private memo: Map<string, OwnershipRecord> | null = null;

  constructor(
    /** On-disk persistence path (empty disables persistence — used in tests). */
    private readonly persistPath: string,
  ) {}

  /** Sibling persistence file for the ownership map (empty disables persistence). */
  private ownershipPath(): string {
    if (!this.persistPath) return '';
    return join(dirname(this.persistPath), '.functions-ownership.json');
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
          if (rec?.owner || Array.isArray(rec?.paramSchema)) {
            memo.set(id, {
              owner: rec.owner,
              paramSchema: Array.isArray(rec.paramSchema) ? rec.paramSchema : undefined,
            });
          }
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
      this.logger.warn(`could not persist function ownership (${(err as Error).message})`);
    }
  }

  /** Record `owner` as the user who deployed `functionId` (preserves any param schema). */
  setOwner(functionId: string, owner: string): void {
    const map = this.map();
    const prior = map.get(functionId);
    map.set(functionId, { owner, paramSchema: prior?.paramSchema });
    this.persist();
  }

  /** Record the typed input schema declared for `functionId` (preserves the owner). */
  setParamSchema(functionId: string, paramSchema?: unknown[]): void {
    const map = this.map();
    const prior = map.get(functionId);
    const schema = Array.isArray(paramSchema) && paramSchema.length > 0 ? paramSchema : undefined;
    if (!schema && !prior?.owner) {
      // Nothing left to keep for this id.
      if (map.delete(functionId)) this.persist();
      return;
    }
    map.set(functionId, { owner: prior?.owner, paramSchema: schema });
    this.persist();
  }

  /** The declared typed input schema for `functionId`, or undefined. */
  getParamSchema(functionId: string): unknown[] | undefined {
    return this.map().get(functionId)?.paramSchema;
  }

  /** The recorded owner of `functionId`, or `undefined` when there is no record (the host decides). */
  getOwner(functionId: string): string | undefined {
    return this.map().get(functionId)?.owner;
  }

  /** Drop the ownership record for `functionId` (called after a successful delete). */
  delete(functionId: string): void {
    const map = this.map();
    if (map.delete(functionId)) this.persist();
  }
}
