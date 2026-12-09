import { ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { createHash } from 'crypto';
import { join } from 'node:path';
import { BaasService } from './baas.service';
import { FunctionOwnershipRegistry } from './function-ownership-registry';
import {
  FunctionInfo,
  FunctionInvocation,
  FunctionLogEntry,
  FunctionResources,
  FunctionRuntime,
  FunctionsStoreService,
  FunctionTrigger,
} from './functions-store.service';

/**
 * Names of app-owned template functions that end users must never delete. The
 * host already refuses a customer's delete or pause of a shared (app-owned)
 * function. The agents demo — which used to provision these via
 * AgentTemplatesService — has been removed, so no app-owned template functions
 * remain and the guard degrades gracefully to never matching. Re-populate this
 * set if your fork provisions its own protected app-owned functions.
 */
const DEFAULT_FUNCTION_NAMES = new Set<string>();

/**
 * What the host says about who owns a function: the owner's address, `null`
 * for the app's own (shared) function, or `undefined` when the record does not
 * say (an older host, or the in-memory store).
 */
type HostOwner = string | null | undefined;

/**
 * Functions service — bridges the smart-app to the host's serverless
 * functions plane.
 *
 * Cluster mode: every call acts FOR the calling customer
 * (`BaasService.forCustomer`): the host binds a deploy to
 * that customer and scopes every read, invoke and delete to their own functions
 * plus the app's shared ones. The cluster's answer is the only answer — a
 * cluster failure is an honest error, never the in-memory store, which is ONE
 * namespace shared by every caller.
 *
 * Open mode (no cluster credentials): the in-memory store serves everything, so
 * the app stays fork-and-run with zero credentials.
 *
 * Ownership: the HOST is the authority (`deployingCustomer` on every function
 * record). The app-local registry only ever REFUSES on top of it (a recorded
 * owner that is not the caller) — it never grants a customer anything the host
 * would refuse, and an owner it does not know is not a pass: the call still
 * goes to the host as the customer, which decides. Pause is the host's too:
 * its flag refuses every invoke through every replica, and only
 * after its owner gate, so a non-owner gets the same 404 as an unknown id.
 */
@Injectable()
export class FunctionsService {
  private readonly logger = new Logger(FunctionsService.name);

  /** Local ownership sidecar: owner fallback and declared param schema. */
  private readonly ownership: FunctionOwnershipRegistry;

  constructor(
    private readonly baas: BaasService,
    private readonly store: FunctionsStoreService,
    /** On-disk persistence path (empty disables persistence — used in tests). */
    @Optional() persistPath?: string,
  ) {
    const resolved = persistPath ?? join(process.cwd(), '.agent-templates.json');
    this.ownership = new FunctionOwnershipRegistry(resolved);
  }

  isClusterMode(): boolean {
    return this.baas.isRegistered();
  }

  async deploy(
    input: {
      name: string;
      code: string;
      runtime?: FunctionRuntime;
      triggers?: FunctionTrigger[];
      resources?: FunctionResources;
      /** Typed input schema declared by the deployer. Stored in the local
       *  ownership sidecar (the cluster function model has no such field) and
       *  merged back on read; never sent to the host. */
      paramSchema?: unknown[];
    },
    /** The deploying customer's wallet (`request.customer.customerAddress`). */
    owner?: string,
    /** The deploying customer's session bearer — the host binds the function to them. */
    customerToken?: string,
  ): Promise<FunctionInfo> {
    const runtime = input.runtime ?? 'nodejs20';
    // The SDK auto-builds the Ed25519 signedCode envelope on deploy; we only
    // need the content hash for the local fingerprint.
    const codeHash = createHash('sha256').update(input.code, 'utf8').digest('hex');
    if (this.isClusterMode()) {
      // Deployed AS the customer: the host records them as `deployingCustomer`,
      // so a same-name deploy by anyone else is a different function
      // (replace-by-name is per owner) and their per-customer cap applies. A
      // host rejection (limit, quota, 403) propagates with its own status.
      const result = await this.baas.functionsDeploy(
        {
          name: input.name,
          code: input.code,
          runtime,
          triggers: input.triggers,
          resources: input.resources,
        },
        customerToken,
      );
      const record = unwrap(result);
      const info = mapFunctionInfo(record, { ...input, runtime, codeHash });
      this.logger.log(`Function deployed via cluster: ${input.name}`);
      // Fallback owner for a host that does not report `deployingCustomer`.
      if (owner) this.ownership.setOwner(info.functionId, owner);
      this.ownership.setParamSchema(info.functionId, input.paramSchema);
      return this.mergeOwnership(info, hostOwnerOf(record));
    }
    const info = this.store.deploy({ ...input, runtime, codeHash, owner });
    if (owner) this.ownership.setOwner(info.functionId, owner);
    this.ownership.setParamSchema(info.functionId, input.paramSchema);
    return this.mergeOwnership(info, undefined);
  }

  /**
   * Overlay the local registry onto a FunctionInfo. The owner is the HOST's
   * (`hostOwner`) whenever the host states one; the registry's record is used
   * only when it does not. `status` is the host's own (its pause included), and
   * the declared param schema comes from the registry.
   */
  private mergeOwnership(info: FunctionInfo, hostOwner: HostOwner): FunctionInfo {
    const localOwner = this.ownership.getOwner(info.functionId);
    const owner = hostOwner === undefined ? (localOwner ?? info.owner) : (hostOwner ?? undefined);
    const paramSchema = this.ownership.getParamSchema(info.functionId);
    return { ...info, owner, paramSchema: paramSchema ?? info.paramSchema };
  }

  /**
   * The functions the caller may see. Cluster mode: the host's answer for this
   * customer (their own functions plus the app's shared ones), with a recorded
   * owner that is not the caller still hidden. Open mode: the whole in-memory
   * store — open mode is single-tenant by construction.
   */
  async listForOwner(caller?: string, customerToken?: string): Promise<FunctionInfo[]> {
    if (this.isClusterMode()) {
      const result = await this.baas.functionsList(customerToken);
      return (normalizeList(result) ?? [])
        .map((record) => this.mergeOwnership(mapFunctionInfo(record, undefined), hostOwnerOf(record)))
        .filter((f) => f.owner === undefined || f.owner === caller);
    }
    return this.store.list().map((f) => this.mergeOwnership(f, undefined));
  }

  /** One function the caller may see, or `undefined` (absent, or not theirs to see). */
  async get(functionId: string, customerToken?: string): Promise<FunctionInfo | undefined> {
    if (this.isClusterMode()) {
      try {
        const record = unwrap(await this.baas.functionsGet(functionId, customerToken));
        return this.mergeOwnership(mapFunctionInfo(record, undefined), hostOwnerOf(record));
      } catch (error) {
        if (error instanceof NotFoundException) return undefined;
        throw error;
      }
    }
    const local = this.store.get(functionId);
    return local ? this.mergeOwnership(local, undefined) : undefined;
  }

  async invoke(
    functionId: string,
    input: unknown,
    customerToken?: string,
  ): Promise<FunctionInvocation | undefined> {
    // No local pause check: the host refuses a paused function (409) only after
    // its owner gate, so a caller who may not see it gets the 404 an unknown id
    // gets. Answering 'paused' here first would confirm someone else's function
    // exists.
    if (this.isClusterMode()) {
      try {
        return (await this.baas.functionsInvoke(functionId, input, customerToken)) as FunctionInvocation;
      } catch (error) {
        if (error instanceof NotFoundException) return undefined;
        throw error;
      }
    }
    return this.store.invoke(functionId, input);
  }

  /**
   * One-shot ephemeral eval: sign the code server-side and run it on the
   * cluster as the calling customer (their metering and quota) without
   * persisting a function. Open mode answers with the in-memory synthetic eval.
   */
  async eval(
    req: {
      code: string;
      name?: string;
      runtime?: FunctionRuntime;
      resources?: FunctionResources;
      /** Runtime payload passed to the handler — distinct from the code. */
      input?: unknown;
    },
    customerToken?: string,
  ): Promise<FunctionInvocation> {
    if (this.isClusterMode()) {
      return (await this.baas.functionsEval(
        {
          name: req.name,
          code: req.code,
          runtime: req.runtime ?? 'nodejs20',
          resources: req.resources,
          input: req.input,
        },
        customerToken,
      )) as FunctionInvocation;
    }
    return this.store.eval({ code: req.code, input: req.input });
  }

  /**
   * Execution logs the caller may read. On the cluster that is the host's
   * answer for this customer: their own function's runs, and on a shared
   * function only the runs they started. An empty array is the
   * truth, not a reason to substitute anything.
   */
  async logs(
    functionId: string,
    opts?: { limit?: number; level?: string; requestId?: string },
    customerToken?: string,
  ): Promise<FunctionLogEntry[]> {
    if (this.isClusterMode()) {
      try {
        return normalizeLogs(await this.baas.functionsLogs(functionId, opts, customerToken)) ?? [];
      } catch (error) {
        if (error instanceof NotFoundException) return [];
        throw error;
      }
    }
    return this.store.logs_for(functionId);
  }

  /**
   * Source + integrity fingerprint for the "view body" feature. On the cluster
   * it is the host's STORED source for a function the caller may see; one they
   * may not see answers `code: null` with no hash, which the controller 404s.
   */
  async code(
    functionId: string,
    customerToken?: string,
  ): Promise<{ functionId: string; code: string | null; codeHash?: string }> {
    if (this.isClusterMode()) {
      try {
        const hostCode = (await this.baas.functionsGetCode(functionId, customerToken)) as {
          code?: string | null;
          codeHash?: string;
          hash?: string;
        };
        return { functionId, code: hostCode?.code ?? null, codeHash: hostCode?.codeHash ?? hostCode?.hash };
      } catch (error) {
        if (error instanceof NotFoundException) return { functionId, code: null };
        throw error;
      }
    }
    const code = this.store.getCode(functionId) ?? null;
    const info = await this.get(functionId);
    return { functionId, code, codeHash: info?.codeHash };
  }

  /**
   * Delete for the HTTP surface. Returns `false` when the function is absent
   * for this caller (the controller answers 404).
   *
   * Open mode: an ungated delete from the single-tenant in-memory store.
   *
   * Cluster mode, always AS the customer — there is no app-authority delete
   * behind this route:
   *   - a function the customer cannot see → `false` (404);
   *   - one of the app's protected template names → Forbidden;
   *   - a known owner (the host's, else the registry's) that is not the caller →
   *     Forbidden 'not your function';
   *   - otherwise the HOST decides: it deletes the customer's own function and
   *     answers 404 for anything else, a shared app function included. An owner
   *     the app does not know is not a pass.
   */
  async removeForOwner(functionId: string, caller?: string, customerToken?: string): Promise<boolean> {
    if (!this.isClusterMode()) return this.store.remove(functionId);

    const info = await this.get(functionId, customerToken);
    if (!info) return false;
    if (DEFAULT_FUNCTION_NAMES.has(info.name)) {
      throw new ForbiddenException('app-owned function cannot be deleted by a user');
    }
    if (info.owner !== undefined && info.owner !== caller) {
      // Do not leak who owns it.
      throw new ForbiddenException('not your function');
    }
    try {
      await this.baas.functionsDelete(functionId, customerToken);
    } catch (error) {
      if (error instanceof NotFoundException) return false;
      throw error;
    }
    this.ownership.delete(functionId);
    return true;
  }

  /** Owner-gated pause (cluster + caller required). Returns the merged FunctionInfo. */
  async pause(functionId: string, caller?: string, customerToken?: string): Promise<FunctionInfo> {
    return this.setPausedForOwner(functionId, caller, customerToken, true);
  }

  /** Owner-gated resume (cluster + caller required). Returns the merged FunctionInfo. */
  async resume(functionId: string, caller?: string, customerToken?: string): Promise<FunctionInfo> {
    return this.setPausedForOwner(functionId, caller, customerToken, false);
  }

  /**
   * Pause/resume ON THE HOST, as the caller. The host persists the
   * flag, so every invoke through every replica is refused until resumed, and
   * authorizes the toggle like an update: only the function's owner may flip
   * it. Another customer's function, and the app's shared ones, are the same
   * 404 an unknown id gets. Requires cluster mode and a caller; open
   * mode has no pause.
   */
  private async setPausedForOwner(
    functionId: string,
    caller: string | undefined,
    customerToken: string | undefined,
    paused: boolean,
  ): Promise<FunctionInfo> {
    const verb = paused ? 'paused' : 'resumed';
    if (!this.isClusterMode() || !caller) {
      throw new ForbiddenException(`function cannot be ${verb} outside an authenticated cluster session`);
    }
    try {
      const record = unwrap(
        paused
          ? await this.baas.functionsPause(functionId, customerToken)
          : await this.baas.functionsResume(functionId, customerToken),
      );
      return this.mergeOwnership(mapFunctionInfo(record, undefined), hostOwnerOf(record));
    } catch (error) {
      if (error instanceof NotFoundException) throw new NotFoundException(`function ${functionId} not found`);
      throw error;
    }
  }
}

/** Pull the function record out of the host's `{ function }` wrapper when present. */
function unwrap(record: unknown): Record<string, unknown> {
  const r = record as { function?: Record<string, unknown> };
  return (r?.function ?? r) as Record<string, unknown>;
}

/**
 * The host's `deployingCustomer` (`<chain>:<address>`, or `'app'` for the
 * app's own shared function) as this app's owner: the address, `null` for a
 * shared function, `undefined` when the record does not carry it.
 */
function hostOwnerOf(record: Record<string, unknown>): HostOwner {
  const deployingCustomer = record?.deployingCustomer;
  if (typeof deployingCustomer !== 'string' || deployingCustomer.length === 0) return undefined;
  if (deployingCustomer === 'app') return null;
  const sep = deployingCustomer.indexOf(':');
  return sep >= 0 ? deployingCustomer.slice(sep + 1) : deployingCustomer;
}

/** Normalize the host's `{ functions }` shape (or a bare array) into an array. */
function normalizeList(result: unknown): Record<string, unknown>[] | null {
  if (Array.isArray(result)) return result as Record<string, unknown>[];
  const r = result as { functions?: unknown };
  return Array.isArray(r?.functions) ? (r.functions as Record<string, unknown>[]) : null;
}

/** Normalize the host's `{ logs }` shape (or a bare array) into an array. */
function normalizeLogs(result: unknown): FunctionLogEntry[] | null {
  if (Array.isArray(result)) return result as FunctionLogEntry[];
  const r = result as { logs?: unknown };
  return Array.isArray(r?.logs) ? (r.logs as FunctionLogEntry[]) : null;
}

/** Coerce the host's function record into this app's local FunctionInfo type. */
function mapFunctionInfo(
  record: unknown,
  fallbackInput?: {
    name?: string;
    runtime?: FunctionRuntime;
    triggers?: FunctionTrigger[];
    resources?: FunctionResources;
    codeHash?: string;
  },
): FunctionInfo {
  const r = unwrap(record);
  const functionId = (r.functionId ?? r.id) as string;
  // Consume the host's real deploy timestamp; never fabricate `now`. The host
  // may expose it as `deployedAt` or `createdAt`. If it omits the field, leave
  // createdAt absent so the UI renders it as unknown rather than the render time.
  const deployedAt = (r.deployedAt as string) ?? (r.createdAt as string);
  return {
    functionId,
    name: (r.name as string) ?? fallbackInput?.name ?? 'unknown',
    runtime: (r.runtime as FunctionRuntime) ?? fallbackInput?.runtime ?? 'nodejs20',
    // The host's own pause refuses every invoke until resumed.
    status: r.paused === true ? 'paused' : ((r.status as FunctionInfo['status']) ?? 'active'),
    triggers: (r.triggers as FunctionTrigger[]) ?? fallbackInput?.triggers ?? [],
    resources: (r.resources as FunctionResources) ?? fallbackInput?.resources ?? {},
    codeHash: (r.codeHash as string) ?? (r.hash as string) ?? fallbackInput?.codeHash,
    createdAt: deployedAt,
    updatedAt: (r.updatedAt as string) ?? deployedAt,
  };
}
