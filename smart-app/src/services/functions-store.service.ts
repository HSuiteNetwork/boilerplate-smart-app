import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';

export type FunctionRuntime = 'nodejs20' | 'nodejs' | 'python3';

export type FunctionTrigger = {
  type: 'http' | 'schedule' | 'event';
  config?: Record<string, unknown>;
};

export type FunctionResources = {
  memoryMb?: number;
  timeoutMs?: number;
};

export type FunctionInfo = {
  functionId: string;
  name: string;
  runtime: FunctionRuntime;
  status: 'active' | 'deploying' | 'failed' | 'paused';
  triggers: FunctionTrigger[];
  resources: FunctionResources;
  codeHash?: string;
  /**
   * The wallet that deployed this function via the Functions tab. `undefined`
   * means app-owned/shared — visible/usable by everyone but NOT user-manageable.
   * In cluster mode it is the host's `deployingCustomer` (the authority); the
   * {@link import('./function-ownership-registry').FunctionOwnershipRegistry}
   * record is the fallback when the host does not report one. The store itself
   * only carries whatever owner it was deployed with.
   */
  owner?: string;
  /**
   * Optional typed input schema declared at deploy time. Opaque to the backend
   * (an array of `{ key, label, type, options?, ... }` the dapp renders as
   * dropdowns/typed fields). Stored in the ownership sidecar because the cluster
   * function model has no such field, and merged onto this record on read.
   */
  paramSchema?: unknown[];
  // Optional: the host may omit a deploy timestamp, in which case we render it
  // as unknown rather than fabricating one. The in-memory store always stamps
  // its own real creation time on deploy.
  createdAt?: string;
  updatedAt?: string;
};

export type FunctionLogEntry = {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  requestId?: string;
};

export type FunctionInvocation = {
  requestId: string;
  // Present on the ephemeral eval path (synthetic `eval-<id>`); a persisted
  // function's invoke result identifies the function by its own id elsewhere.
  functionId?: string;
  status: 'success' | 'error' | 'timeout';
  result?: unknown;
  error?: string;
  duration: number;
  logs?: string[];
};

/**
 * In-memory store for the Functions tab — OPEN MODE ONLY.
 *
 * Serves the zero-credential fork-and-run path. It is one namespace shared by
 * every caller, so in cluster mode the FunctionsService never reads or writes
 * it: the host's answer for the calling customer is the only answer there.
 */
@Injectable()
export class FunctionsStoreService {
  private readonly logger = new Logger(FunctionsStoreService.name);
  private readonly functions = new Map<string, FunctionInfo>();
  private readonly logs = new Map<string, FunctionLogEntry[]>();
  private readonly code = new Map<string, string>();

  deploy(input: {
    name: string;
    code: string;
    runtime?: FunctionRuntime;
    triggers?: FunctionTrigger[];
    resources?: FunctionResources;
    codeHash?: string;
    /** Owner wallet for a user-deployed function; omit/undefined = app-owned/shared. */
    owner?: string;
  }): FunctionInfo {
    const functionId = `fn-${randomUUID().slice(0, 16)}`;
    const now = new Date().toISOString();
    const info: FunctionInfo = {
      functionId,
      name: input.name,
      runtime: input.runtime ?? 'nodejs20',
      status: 'active',
      triggers: input.triggers ?? [],
      resources: input.resources ?? {},
      codeHash: input.codeHash,
      owner: input.owner,
      createdAt: now,
      updatedAt: now,
    };
    this.functions.set(functionId, info);
    this.code.set(functionId, input.code);
    this.appendLog(functionId, 'INFO', `function ${input.name} deployed`);
    this.logger.debug(`function.deploy ${functionId}`);
    return info;
  }

  list(): FunctionInfo[] {
    return Array.from(this.functions.values()).sort((a, b) =>
      (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
    );
  }

  get(functionId: string): FunctionInfo | undefined {
    return this.functions.get(functionId);
  }

  /** The source captured at deploy time — `undefined` if not held. */
  getCode(functionId: string): string | undefined {
    return this.code.get(functionId);
  }

  invoke(functionId: string, input: unknown): FunctionInvocation | undefined {
    const fn = this.functions.get(functionId);
    if (!fn) return undefined;
    const requestId = randomUUID();
    this.appendLog(functionId, 'INFO', 'in-memory invoke', requestId);
    return {
      requestId,
      status: 'success',
      result: { echoed: input, ok: true },
      duration: 0,
      logs: ['[INFO] in-memory invoke'],
    };
  }

  /**
   * One-shot ephemeral eval. Mirrors the cluster's `/eval` contract without a
   * runtime: there is no function to persist, so it just echoes the input back
   * as a successful synthetic invocation (the in-memory path can't actually run
   * arbitrary code, but this app still gets a coherent result shape).
   */
  eval(input: { code: string; input?: unknown }): FunctionInvocation {
    return {
      requestId: randomUUID(),
      functionId: `eval-${randomUUID().slice(0, 16)}`,
      status: 'success',
      result: { echoed: input.input ?? null, ok: true },
      duration: 0,
      logs: ['[INFO] in-memory eval'],
    };
  }

  logs_for(functionId: string): FunctionLogEntry[] {
    return this.logs.get(functionId) ?? [];
  }

  remove(functionId: string): boolean {
    const existed = this.functions.delete(functionId);
    this.logs.delete(functionId);
    this.code.delete(functionId);
    return existed;
  }

  private appendLog(
    functionId: string,
    level: FunctionLogEntry['level'],
    message: string,
    requestId?: string,
  ): void {
    const entry: FunctionLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      requestId,
    };
    const list = this.logs.get(functionId) ?? [];
    list.push(entry);
    this.logs.set(functionId, list);
  }
}
