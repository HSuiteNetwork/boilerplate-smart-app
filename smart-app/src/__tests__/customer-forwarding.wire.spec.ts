import { Controller, Get, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { BaasClient, deriveIntentEntityId } from '@hsuite/smart-engines-sdk';
import { Wallet, decode, encode, verifySignature, xrpToDrops } from 'xrpl';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import { CUSTOMER_REQUEST_ENHANCERS } from '../app.module';
import { SupportedChain } from '../common/interfaces/chain-support.interface';
import { GlobalExceptionFilter } from '../filters/global-exception.filter';
import { AccountsController } from '../modules/accounts/accounts.controller';
import { AccountsService } from '../modules/accounts/accounts.service';
import { EntitiesController } from '../modules/entities/entities.controller';
import { EntitiesService } from '../modules/entities/entities.service';
import { EntitiesStoreService } from '../modules/entities/entities-store.service';
import { AccountTemplatesController } from '../modules/rules/account-templates.controller';
import { AccountTemplatesService } from '../modules/rules/account-templates.service';
import { RulesController } from '../modules/rules/rules.controller';
import { RulesService } from '../modules/rules/rules.service';
import { RulesStoreService } from '../modules/rules/rules-store.service';
import { TokensController } from '../modules/tokens/tokens.controller';
import { TokensService } from '../modules/tokens/tokens.service';
import { TransfersController } from '../modules/transfers/transfers.controller';
import { TransfersService } from '../modules/transfers/transfers.service';
import { BaasController } from '../services/baas.controller';
import { BaasService } from '../services/baas.service';
import { BaasStoreService } from '../services/baas-store.service';
import { FunctionsController } from '../services/functions.controller';
import { FunctionsService } from '../services/functions.service';
import { FunctionsStoreService } from '../services/functions-store.service';

/**
 * Every customer-serving route that reaches the host, driven over HTTP through
 * the app's real wiring — the global CustomerSessionGuard + the SDK's
 * SdkRequestContextInterceptor exactly as AppModule registers them, the real
 * controllers and services, and the REAL SDK `BaasClient` — against a fake
 * host that keeps the real host's ownership rules.
 *
 * The contract: every request the app makes to the host while serving a
 * customer carries `X-Customer-Session-Token` = THAT customer's session, under
 * the app's own bearer — except the entity-tier owner routes (list, delete),
 * which take the owner from `Authorization` and so get the customer's bearer
 * there (`onBehalfOf`), never the app's. Every entity CREATE (single-shot and
 * two-phase) is platform-paid on the host: it goes out under the app's
 * bearer, vouching for the customer (`X-Customer-Session-Claim`) and
 * sponsoring them (`X-Platform-Paid-Sponsor: app`). A route that would make
 * the app's own platform-paid write (rule publish, `/api/accounts`,
 * `/api/tokens`) is the app owner's only: a customer is refused before
 * anything reaches the host, and the owner's calls are the app's own (no
 * customer header, no sponsor header).
 */

const APP_ID = 'app-under-test';
const APP_BEARER = 'Bearer app-session-token';
const HOST = 'http://host.test';
/** The app's own wallet (XRPL_SEED) = its developerWallet on the host = its owner. A real key: it signs app-paid funding. */
const APP_WALLET = Wallet.fromEntropy(new Uint8Array(16).fill(7));
const OWNER = APP_WALLET.classicAddress;
/** The address an app-paid XRPL prepare says it is creating, and the reserve it declares. */
const NEW_ENTITY = Wallet.fromEntropy(new Uint8Array(16).fill(9)).classicAddress;
const RESERVE_XRP = '1.2';
const SESSIONS: Record<string, { customerChain: string; customerAddress: string }> = {
  'tok-A': { customerChain: 'xrpl', customerAddress: 'rAliceXXXXXXXXXXXXXXXXXXXXXXXXXXX' },
  'tok-B': { customerChain: 'xrpl', customerAddress: 'rBobXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' },
  'tok-OWNER': { customerChain: 'xrpl', customerAddress: OWNER },
};
const FUNCTIONS = `/api/v3/baas/functions/${APP_ID}`;

type Seen = { method: string; path: string; headers: Record<string, string>; body: any };
/** One creation operation in the host's journal (`GET /api/v3/baas/operations/:id`'s projection, plus its owner). */
type HostOp = {
  operationId: string;
  entityId: string;
  status: 'pending' | 'prepared' | 'finalized' | 'aborted';
  chain: string;
  ownerWallet: string;
  prepared?: unknown;
  finalized?: unknown;
};
/**
 * The registry's agentId for an async agent's `agent-<32 hex>` entityId. Stands
 * in for the host's `agentIdForEntityId` (a uuidv5 of the entityId): any id that
 * is not the entityId exercises the same path. Other entityIds have none.
 */
const registryAgentId = (entityId: string): string | undefined =>
  /^agent-[a-f0-9]{32}$/.test(entityId) ? `reg-${entityId.slice('agent-'.length)}` : undefined;
type HostFn = {
  functionId: string;
  name: string;
  code: string;
  deployingCustomer: string;
  runtime: string;
  paused?: boolean;
};

/** A host that keeps the develop host's ownership rules for the planes these routes reach. */
class FakeHost {
  fns = new Map<string, HostFn>();
  runs: Array<{ functionId: string; actor: string }> = [];
  entities = new Map<string, { entityId: string; entityType: string; ownerWallet: string }>();
  rules: any[] = [];
  /** Rewrites the funding Payment an app-paid XRPL prepare returns (a host that lies). */
  tamperFunding?: (tx: Record<string, unknown>) => Record<string, unknown>;
  /** The creation-operation journal behind every `wait: false` admission, keyed by operationId = entityId. */
  ops = new Map<string, HostOp>();
  /** `(app, key)` → the operation the first admission bound: a repeated key never starts a second create. */
  opKeys = new Map<string, string>();
  /** Records every admitted operation as aborted instead of settled (a ceremony the recovery sweep aborts). */
  abortOperations = false;
  /** Leaves a finalized agent operation without its registry agentId (a host that does not project it). */
  omitAgentId = false;
  /** Challenges the host issued, keyed by challenge → who it was issued for. */
  private seq = 0;

  /**
   * The funding Payment the validator's XrplEntityCreationPreparerService builds
   * for an app-paid XRPL create: from the payer to the new entity, for the
   * reserve, autofilled and unsigned.
   */
  private fundingPayment(payer: string): string {
    const tx: Record<string, unknown> = {
      TransactionType: 'Payment',
      Account: payer,
      Destination: NEW_ENTITY,
      Amount: xrpToDrops(RESERVE_XRP),
      Fee: '12',
      Sequence: 7,
      LastLedgerSequence: 1000,
      SigningPubKey: '',
    };
    return encode((this.tamperFunding ?? ((t) => t))(tx) as any);
  }

  /** `<chain>:<address>` for the forwarded customer; undefined when the app acts as itself. */
  private actor(headers: Record<string, string>): string | undefined {
    const token = headers['x-customer-session-token'];
    if (!token) return undefined;
    const s = SESSIONS[token];
    if (!s) throw Object.assign(new Error('unknown customer session'), { status: 401 });
    return `${s.customerChain}:${s.customerAddress}`;
  }

  /** host-baas-functions.service.ts isOwnerAuthorized(allowShared=true). */
  private visible(f: HostFn | undefined, actor: string | undefined): f is HostFn {
    if (!f) return false;
    return actor ? f.deployingCustomer === actor || f.deployingCustomer === 'app' : f.deployingCustomer === 'app';
  }

  seedSharedFunction(name: string): string {
    const functionId = `fn-${++this.seq}`;
    this.fns.set(functionId, { functionId, name, code: 'SHARED', deployingCustomer: 'app', runtime: 'nodejs20' });
    return functionId;
  }

  /** Journal one admitted operation and answer the 202 admission. */
  private admit(op: HostOp): { status: number; body: unknown } {
    const recorded: HostOp = this.abortOperations
      ? { operationId: op.operationId, entityId: op.entityId, chain: op.chain, ownerWallet: op.ownerWallet, status: 'aborted' }
      : op;
    this.ops.set(op.operationId, recorded);
    return { status: 202, body: { operationId: op.operationId, status: 'pending' } };
  }

  handle(method: string, path: string, headers: Record<string, string>, body: any): { status: number; body: unknown } {
    const ok = (b: unknown) => ({ status: 200, body: b });
    const notFound = { status: 404, body: { message: 'not found' } };

    if (path === '/api/v3/baas/customer-session/validate') {
      const token = (headers['authorization'] ?? '').replace(/^Bearer /, '');
      const s = SESSIONS[token];
      if (!s) return { status: 401, body: { message: 'invalid session' } };
      return ok({ sessionId: `s-${token}`, appId: APP_ID, ...s, createdAt: 'c', expiresAt: 'e', lastActivityAt: 'l' });
    }

    const actor = this.actor(headers);

    if (path.startsWith(FUNCTIONS)) {
      const rest = path.slice(FUNCTIONS.length).split('/').filter(Boolean);
      if (rest.length === 0 && method === 'POST') {
        // host-functions.controller.ts: no customer and no appOwned → 403; customer + appOwned → 403.
        if (!actor && body?.appOwned !== true) return { status: 403, body: { message: 'customer or appOwned required' } };
        if (actor && body?.appOwned === true) return { status: 403, body: { message: 'appOwned with a customer' } };
        const owner = actor ?? 'app';
        // Replace-by-name is per (app, owner, name).
        const same = [...this.fns.values()].find((f) => f.deployingCustomer === owner && f.name === body.name);
        const functionId = same?.functionId ?? `fn-${++this.seq}`;
        this.fns.set(functionId, { functionId, name: body.name, code: body.code, deployingCustomer: owner, runtime: body.runtime });
        return ok({ functionId, name: body.name, status: 'active', runtime: body.runtime, deployingCustomer: owner });
      }
      if (rest.length === 0 && method === 'GET') {
        return ok({ functions: [...this.fns.values()].filter((f) => this.visible(f, actor)).map(({ code: _c, ...f }) => f) });
      }
      if (rest[0] === 'eval') return ok({ requestId: 'r-eval', functionId: 'eval', status: 'success', result: { actor }, duration: 1 });
      const f = this.fns.get(rest[0]);
      // requireDeletableFunction / requireEditableFunction: the owner only (a
      // customer never deletes or pauses a shared function) — else a 404.
      const editable = f && (actor ? f.deployingCustomer === actor : f.deployingCustomer === 'app');
      if (method === 'DELETE') {
        if (!editable) return notFound;
        this.fns.delete(f.functionId);
        return ok({ deleted: true });
      }
      if (method === 'POST' && (rest[1] === 'pause' || rest[1] === 'resume')) {
        if (!editable) return notFound;
        f.paused = rest[1] === 'pause';
        const { code: _c, ...info } = f;
        return ok(info);
      }
      if (!this.visible(f, actor)) return notFound;
      if (rest[1] === 'code') return ok({ functionId: f.functionId, code: f.code, codeHash: `h-${f.code}` });
      if (rest[1] === 'invoke') {
        // assertNotPaused: AFTER the owner gate, so only a caller who may see it learns it is paused.
        if (f.paused) return { status: 409, body: { message: 'Function is paused' } };
        this.runs.push({ functionId: f.functionId, actor: actor ?? 'app' });
        return ok({ requestId: `r-${this.runs.length}`, functionId: f.functionId, status: 'success', result: { ok: true }, duration: 1 });
      }
      if (rest[1] === 'logs') {
        // On a shared function a customer sees only the runs they started; the app sees all.
        const mine = f.deployingCustomer === actor || !actor;
        const logs = this.runs
          .filter((r) => r.functionId === f.functionId && (mine || r.actor === actor))
          .map((r, i) => ({ timestamp: `t${i}`, level: 'INFO', message: `run by ${r.actor}` }));
        return ok({ logs });
      }
      const { code: _c, ...info } = f;
      return ok(info);
    }

    // Entity-tier owner routes take the owner from `Authorization`: the app's own
    // bearer is the app (its wallet), a customer's bearer (sent via `onBehalfOf`)
    // is that customer.
    const ownerWallet =
      headers['authorization'] === APP_BEARER
        ? OWNER
        : SESSIONS[(headers['authorization'] ?? '').replace(/^Bearer /, '')]?.customerAddress;

    // The creates, as develop's smart-host serves them: `@PlatformPaidWrite`
    // → AppAuthorityGuard admits only the APP-OWNER principal, and a relayed
    // customer only when the app sponsors them. `execute-create` is claim-tier:
    // the caller must resolve to the owner the prepare bound.
    const claimed = SESSIONS[headers['x-customer-session-claim'] ?? '']?.customerAddress;
    const createRoute = /^\/api\/v3\/baas\/entities\/(createToken|createAccount|createTopic|createAgent|prepare-create)$/.exec(path);
    if (method === 'POST' && createRoute) {
      if (headers['authorization'] !== APP_BEARER) {
        return { status: 403, body: { message: 'platform-paid write: app-owner session only' } };
      }
      if (headers['x-customer-session-claim'] && headers['x-platform-paid-sponsor'] !== 'app') {
        return { status: 403, body: { message: 'platform-paid write for a customer must be sponsored' } };
      }
      // `wait: false` admits the create to the journal and answers 202; the
      // SDK then follows it on GET /operations/:id. The keyed routes need the key.
      const admitAsync = body?.wait === false;
      if (admitAsync) {
        if (!body.idempotencyKey) return { status: 400, body: { message: 'wait: false requires an idempotencyKey' } };
        const bound = this.opKeys.get(body.idempotencyKey);
        if (bound) return { status: 202, body: { operationId: bound, status: 'pending' } };
      }
      const entityType =
        createRoute[1] === 'prepare-create' ? body.entityType : createRoute[1].replace('create', '').toLowerCase();
      let entityId = `ent-${++this.seq}`;
      if (entityType === 'agent') {
        // Security: no signed owner intent, no agent; the agent is the vouched customer's.
        if (!body.creationIntent?.message) return { status: 400, body: { message: 'creationIntent required' } };
        entityId = deriveIntentEntityId(JSON.parse(body.creationIntent.message));
      }
      // entities.controller.ts resolveCreateOwner: an agent is the vouched
      // customer's; every other type is the session wallet's (the app's).
      const owner = entityType === 'agent' ? (claimed ?? OWNER) : OWNER;
      this.entities.set(entityId, { entityId, entityType, ownerWallet: owner });
      const isPrepare = createRoute[1] === 'prepare-create';
      const product =
        isPrepare && body.chain === 'xrpl' && body.payerAccountId === OWNER
          ? {
              entityId,
              chain: 'xrpl',
              prepared: [{ transactionBytes: this.fundingPayment(OWNER) }],
              address: NEW_ENTITY,
              reserveRequirement: RESERVE_XRP,
            }
          : isPrepare
            ? { entityId, chain: body.chain, prepared: [{ transactionBytes: '00' }], address: 'rNewEntity', reserveRequirement: '1' }
            : { entityId, chainAccounts: {} };
      if (!admitAsync) return ok(product);
      this.opKeys.set(body.idempotencyKey, entityId);
      return this.admit({
        operationId: entityId,
        entityId,
        chain: body.chain ?? body.primaryChain,
        ownerWallet: owner,
        status: isPrepare ? 'prepared' : 'finalized',
        ...(isPrepare ? { prepared: product } : { finalized: product }),
      });
    }
    if (method === 'POST' && path === '/api/v3/baas/entities/execute-create') {
      const e = this.entities.get(body.entityId);
      const caller = e?.entityType === 'agent' && ownerWallet === OWNER ? (claimed ?? OWNER) : ownerWallet;
      if (!e || e.ownerWallet !== caller) return notFound;
      const finalized = { entityId: e.entityId, chainAccounts: { xrpl: 'rNewEntity' } };
      if (body?.wait !== false) return ok(finalized);
      // An async execute finalizes a JOURNALED draft only.
      const op = this.ops.get(e.entityId);
      if (!op || op.status !== 'prepared') {
        return { status: 400, body: { message: 'async execute needs a draft prepared with wait: false' } };
      }
      return this.admit({ ...op, status: 'finalized', finalized });
    }
    if (method === 'GET' && path.startsWith('/api/v3/baas/operations/')) {
      // operations.controller.ts getStatus + operation-owners.ts operationReadOwners:
      // the caller reads an operation recorded under its session wallet (an
      // app-relayed non-agent create is the app's) or under the validated
      // forwarded customer (an agent is theirs). Anyone else gets the same 404
      // as an absent operation.
      const forwarded =
        SESSIONS[headers['x-customer-session-token'] ?? '']?.customerAddress ?? claimed;
      const owners = [ownerWallet, forwarded].filter((w): w is string => !!w);
      const op = this.ops.get(decodeURIComponent(path.split('/').pop()!));
      if (!op || !owners.includes(op.ownerWallet)) return { status: 404, body: { message: 'Operation not found' } };
      const { ownerWallet: _owner, ...projection } = op;
      // finalizedWithAgentId: a finalized agent carries the registry's agentId.
      const agentId = this.omitAgentId ? undefined : registryAgentId(op.entityId);
      if (op.status === 'finalized' && agentId && typeof op.finalized === 'object' && op.finalized) {
        return ok({ ...projection, finalized: { ...op.finalized, agentId } });
      }
      return ok(projection);
    }
    if (path === '/api/v3/baas/entities' && method === 'GET') {
      // resolveReadOwner (develop entities.controller.ts `list`): the forwarded
      // customer session, else the session wallet; never the `owner` query.
      const reader = actor ? actor.slice(actor.indexOf(':') + 1) : ownerWallet;
      if (!reader) return { status: 401, body: { message: 'owner session required' } };
      const entities = [...this.entities.values()].filter((e) => e.ownerWallet === reader);
      return ok({ entities, count: entities.length });
    }
    if (path.startsWith('/api/v3/baas/entities/') && method === 'DELETE') {
      const e = this.entities.get(decodeURIComponent(path.split('/').pop()!));
      if (!ownerWallet || !e || e.ownerWallet !== ownerWallet) return notFound;
      this.entities.delete(e.entityId);
      return ok({ deleted: true });
    }
    if (path.startsWith('/api/v3/baas/entities/') && method === 'GET') {
      // resolveReadOwner: the forwarded customer, else the app's own wallet.
      const reader = actor ? actor.slice(actor.indexOf(':') + 1) : OWNER;
      const e = this.entities.get(decodeURIComponent(path.split('/').pop()!));
      if (!e || e.ownerWallet !== reader) return notFound;
      return ok({ ...e, chainAccounts: { xrpl: { address: 'rEntity' } }, createdAt: 'c' });
    }

    if (path === '/api/v3/baas/rules' && method === 'GET') return ok({ rules: this.rules });
    if (path === '/api/v3/baas/rules/publish' && method === 'POST') {
      const rec = { ruleRef: { chain: 'xrpl', topicId: '0.0.1', consensusTimestamp: `ts-${++this.seq}` }, rule: body, owner: 'app' };
      this.rules.push(rec);
      return ok(rec);
    }

    if (path.startsWith('/api/v3/baas/db/')) {
      const doc = { _id: 'doc-1', data: { title: 'x' }, createdAt: 1, updatedAt: 1, version: 1 };
      if (method === 'DELETE') return ok({ deleted: true, stateTransition: {} });
      if (path.endsWith('/proof')) return ok({ proof: { root: 'r', leaf: 'l', siblings: [], path: [] } });
      if (method === 'GET' || path.includes('/find')) return ok({ documents: [doc], total: 1 });
      return ok({ document: doc, stateTransition: {} });
    }
    if (path.startsWith('/api/v3/baas/storage')) {
      if (method === 'DELETE') return ok({ deleted: true });
      if (method === 'POST') return ok({ fileId: 'f-1', cid: 'Qm1', filename: 'a.txt', size: 2 });
      if (path.includes('/download') || path.includes('Qm1')) return ok({ bytes: 'hi' });
      return ok({ files: [], total: 0 });
    }
    if (path.startsWith('/api/v3/baas/messaging')) {
      if (method === 'POST') return ok({ messageId: 'm-1', topic: 'room', payload: 'hi', timestamp: 1 });
      return ok({ messages: [], total: 0, hasMore: false });
    }

    return { status: 500, body: { message: `fake host has no route for ${method} ${path}` } };
  }
}

/**
 * The validator client `SmartEngineService.getClient()` returns: it carries the
 * app's own `VALIDATOR_API_KEY` and names no customer, so whoever reaches one of
 * these methods acts as the app.
 */
const VALIDATOR_METHODS = [
  'mintToken',
  'burnToken',
  'pauseToken',
  'unpauseToken',
  'restrictAccount',
  'unrestrictAccount',
  'enableCompliance',
  'disableCompliance',
  'wipeFromAccount',
  'transfer',
] as const;
const validator = Object.fromEntries(
  VALIDATOR_METHODS.map((m) => [m, jest.fn(async (args: unknown) => ({ method: m, args }))]),
) as Record<(typeof VALIDATOR_METHODS)[number], jest.Mock>;

/** Calls a handler makes with the BARE app client: the request context must forward the caller. */
@Controller('probe')
class AmbientProbeController {
  constructor(private readonly baas: BaasService) {}

  @Get('bare-db')
  async bareDb(): Promise<unknown> {
    return this.baas.getBaasClient()!.db.find('notes');
  }
}

describe('customer-serving routes → real SDK → host: the caller rides every request', () => {
  let app: INestApplication;
  let base: string;
  let host: FakeHost;
  let seen: Seen[];
  let realFetch: typeof fetch;
  /** What the app sent the host while booting (before any request was served). */
  let bootCalls: Seen[];
  /** The ruleRefs the host handed out for the boot publish. */
  let bootPublishedRefs: Set<string>;

  /** Host requests other than the guard's own session validation. */
  const hostCalls = () => seen.filter((r) => r.path !== '/api/v3/baas/customer-session/validate');

  const call = async (token: string | undefined, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = {};
    if (token) headers['authorization'] = `Bearer ${token}`;
    let payload: RequestInit['body'];
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await realFetch(`${base}${path}`, { method, headers, body: payload });
    const text = await res.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  };

  beforeAll(async () => {
    realFetch = globalThis.fetch.bind(globalThis);
    host = new FakeHost();
    seen = [];
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.origin !== HOST) return realFetch(input, init);
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
      const method = init?.method ?? 'GET';
      let body: any;
      if (typeof init?.body === 'string') {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      seen.push({ method, path: url.pathname, headers, body });
      const out = host.handle(method, url.pathname, headers, body);
      return new Response(JSON.stringify(out.body), { status: out.status, headers: { 'Content-Type': 'application/json' } });
    });

    const baas = new BaasService(new ConfigService({}));
    const client = new BaasClient({ hostUrl: HOST, appId: APP_ID, authToken: 'app-session-token', allowInsecure: true, pathPrefix: '' });
    // The SDK signs function code with a dynamic `import('crypto')`, which jest's
    // CommonJS VM refuses without --experimental-vm-modules. Stub ONLY the
    // signature (not the wire): deploy / eval still go out through the real client.
    jest
      .spyOn(Object.getPrototypeOf(client.functions), 'signCode')
      .mockImplementation(async (code: unknown) => ({ code, hash: 'h', timestamp: 't', signature: 's', publicKey: 'p' }));
    Object.assign(baas as any, { client, appId: APP_ID, sessionToken: 'app-session-token', signerInfo: { address: OWNER, wallet: APP_WALLET } });
    (baas as any).onModuleInit = async () => undefined; // registered by hand above; no env-driven connect

    const moduleRef = await Test.createTestingModule({
      controllers: [
        FunctionsController,
        EntitiesController,
        BaasController,
        AccountsController,
        TokensController,
        TransfersController,
        // Before RulesController, as in rules.module.ts: `GET /rules/:consensusTimestamp`
        // would otherwise shadow `GET /rules/templates`.
        AccountTemplatesController,
        RulesController,
        AmbientProbeController,
      ],
      providers: [
        { provide: BaasService, useValue: baas },
        FunctionsStoreService,
        {
          provide: FunctionsService,
          useFactory: (b: BaasService, s: FunctionsStoreService) => new FunctionsService(b, s, ''),
          inject: [BaasService, FunctionsStoreService],
        },
        EntitiesStoreService,
        { provide: EntitiesService, useFactory: (b: BaasService) => new EntitiesService(b, ''), inject: [BaasService] },
        BaasStoreService,
        RulesService,
        RulesStoreService,
        {
          provide: AccountTemplatesService,
          useFactory: (r: RulesService, s: RulesStoreService) => new AccountTemplatesService(r, s, ''),
          inject: [RulesService, RulesStoreService],
        },
        AccountsService,
        TokensService,
        TransfersService,
        { provide: SmartEngineService, useValue: { getClient: () => validator } },
        { provide: APP_FILTER, useClass: GlobalExceptionFilter },
        ...CUSTOMER_REQUEST_ENHANCERS,
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');

    // Boot published the account-template galleries as the app (outside any request).
    const templates = moduleRef.get(AccountTemplatesService);
    for (let i = 0; i < 100; i++) {
      try {
        await templates.listPublished(SupportedChain.XRPL);
        await templates.listPublished(SupportedChain.HEDERA);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 10));
      }
    }
    bootCalls = [...seen];
    bootPublishedRefs = new Set(host.rules.map((r) => r.ruleRef.consensusTimestamp));
  });

  afterAll(async () => {
    await app?.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    seen.length = 0;
  });

  it('boot published the rule-template gallery as the app: no customer, no sponsor on those writes', () => {
    const publishes = bootCalls.filter((r) => r.method === 'POST' && r.path === '/api/v3/baas/rules/publish');
    expect(publishes.length).toBeGreaterThan(0);
    for (const r of bootCalls) {
      expect(r.headers['x-customer-session-token']).toBeUndefined();
      expect(r.headers['x-platform-paid-sponsor']).toBeUndefined();
      expect(r.headers['authorization']).toBe(APP_BEARER);
    }
  });

  describe('every customer-serving route sends X-Customer-Session-Token = the caller', () => {
    let fnId: string;

    beforeAll(() => {
      host.entities.set('ent-A', { entityId: 'ent-A', entityType: 'token', ownerWallet: SESSIONS['tok-A'].customerAddress });
    });

    const routes: Array<[string, string, () => string, (() => unknown)?]> = [
      ['functions deploy', 'POST', () => '/functions', () => ({ name: 'wire-fn', code: 'module.exports = async () => 1' })],
      ['functions list', 'GET', () => '/functions'],
      ['functions get', 'GET', () => `/functions/${fnId}`],
      ['functions code', 'GET', () => `/functions/${fnId}/code`],
      ['functions invoke', 'POST', () => `/functions/${fnId}/invoke`, () => ({ input: { n: 1 } })],
      ['functions logs', 'GET', () => `/functions/${fnId}/logs`],
      ['functions eval', 'POST', () => '/functions/eval', () => ({ code: 'module.exports = async () => 2' })],
      ['functions pause', 'POST', () => `/functions/${fnId}/pause`],
      ['functions resume', 'POST', () => `/functions/${fnId}/resume`],
      ['functions delete', 'DELETE', () => `/functions/${fnId}`],
      ['entities get', 'GET', () => '/entities/ent-A'],
      ['db create', 'POST', () => '/baas/db/notes', () => ({ title: 'x' })],
      ['db list', 'GET', () => '/baas/db/notes'],
      ['db get', 'GET', () => '/baas/db/notes/doc-1'],
      ['db proof', 'GET', () => '/baas/db/notes/doc-1/proof'],
      ['db update', 'PUT', () => '/baas/db/notes/doc-1', () => ({ title: 'y' })],
      ['db delete', 'DELETE', () => '/baas/db/notes/doc-1'],
      ['storage upload', 'POST', () => '/baas/storage/upload', () => {
        const fd = new FormData();
        fd.append('file', new Blob(['hi'], { type: 'text/plain' }), 'a.txt');
        return fd;
      }],
      ['storage list', 'GET', () => '/baas/storage'],
      ['storage download', 'GET', () => '/baas/storage/download/Qm1'],
      ['storage delete', 'DELETE', () => '/baas/storage/Qm1'],
      ['messaging publish', 'POST', () => '/baas/messaging/publish', () => ({ topic: 'room', payload: 'hi' })],
      ['messaging history', 'GET', () => '/baas/messaging/room/history'],
      ['a bare app-client call inside the request (ambient forwarding)', 'GET', () => '/probe/bare-db'],
    ];

    it.each(routes.map(([name, method, path, body]) => ({ name, method, path, body })))('$name', async ({ name, method, path, body }) => {
      const res = await call('tok-A', method, path(), body?.());
      expect({ name, status: res.status, served: res.status < 400 }).toEqual({ name, status: res.status, served: true });
      if (name === 'functions deploy') fnId = res.body.functionId;
      const calls = hostCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const r of calls) {
        expect({ route: name, to: `${r.method} ${r.path}`, customer: r.headers['x-customer-session-token'] }).toEqual({
          route: name,
          to: `${r.method} ${r.path}`,
          customer: 'tok-A',
        });
        expect(r.headers['authorization']).toBe(APP_BEARER);
        expect(r.headers['x-platform-paid-sponsor']).toBeUndefined();
      }
    });
  });

  describe('a route param that would address another upstream route is a 400, and nothing is sent', () => {
    it.each([
      ['GET', '/baas/db/collections'],
      ['POST', '/baas/db/collections'],
      ['DELETE', '/baas/db/collections/notes'],
      ['DELETE', '/baas/db/COLLECTIONS/notes'],
      ['GET', '/baas/db/stats'],
      ['GET', '/baas/db/state/root'],
      ['GET', '/baas/db/.%2F./app-other'],
      ['GET', '/baas/storage/download/.%2F.'],
      ['GET', '/functions/%252e%252e'],
      ['GET', '/functions/stats'],
      ['GET', '/entities/.%2F.'],
    ])('%s %s', async (method, path) => {
      const res = await call('tok-A', method, path, method === 'POST' ? { name: 'x' } : undefined);
      expect({ path, status: res.status }).toEqual({ path, status: 400 });
      expect(hostCalls()).toEqual([]);
    });

    it.each(['../x', 'a%2Fb'])('nor a published topic %j', async (topic) => {
      expect((await call('tok-A', 'POST', '/baas/messaging/publish', { topic, payload: 'x' })).status).toBe(400);
      expect(hostCalls()).toEqual([]);
    });
  });

  describe('customer A / customer B isolation on the functions plane', () => {
    it('B cannot read the logs of A\'s function (404), and sees only their own runs on a shared one', async () => {
      const a = await call('tok-A', 'POST', '/functions', { name: 'a-private', code: 'A' });
      expect(a.status).toBe(201);
      await call('tok-A', 'POST', `/functions/${a.body.functionId}/invoke`, { input: {} });
      expect((await call('tok-B', 'GET', `/functions/${a.body.functionId}/logs`)).status).toBe(404);
      const ownLogs = await call('tok-A', 'GET', `/functions/${a.body.functionId}/logs`);
      expect(ownLogs.body.logs.map((l: any) => l.message)).toEqual([`run by xrpl:${SESSIONS['tok-A'].customerAddress}`]);

      const shared = host.seedSharedFunction('shared-greeter');
      await call('tok-A', 'POST', `/functions/${shared}/invoke`, { input: {} });
      await call('tok-B', 'POST', `/functions/${shared}/invoke`, { input: {} });
      const bLogs = await call('tok-B', 'GET', `/functions/${shared}/logs`);
      expect(bLogs.status).toBe(200);
      expect(bLogs.body.logs.map((l: any) => l.message)).toEqual([`run by xrpl:${SESSIONS['tok-B'].customerAddress}`]);
    });

    it("B cannot delete A's function, nor a shared one", async () => {
      const a = await call('tok-A', 'POST', '/functions', { name: 'a-keep', code: 'A' });
      expect((await call('tok-B', 'DELETE', `/functions/${a.body.functionId}`)).status).toBe(404);
      expect(host.fns.get(a.body.functionId)?.deployingCustomer).toBe(`xrpl:${SESSIONS['tok-A'].customerAddress}`);

      const shared = host.seedSharedFunction('shared-keep');
      expect((await call('tok-B', 'DELETE', `/functions/${shared}`)).status).toBe(404);
      expect(host.fns.has(shared)).toBe(true);
    });

    it("pause is the host's, as the owner: B can neither pause A's function nor learn it is paused", async () => {
      const a = await call('tok-A', 'POST', '/functions', { name: 'a-pausable', code: 'A' });
      const id = a.body.functionId;
      expect((await call('tok-B', 'POST', `/functions/${id}/pause`)).status).toBe(404);
      expect(host.fns.get(id)?.paused).toBeFalsy();

      const paused = await call('tok-A', 'POST', `/functions/${id}/pause`);
      expect({ status: paused.status, fn: paused.body.status }).toEqual({ status: 201, fn: 'paused' });
      expect(host.fns.get(id)?.paused).toBe(true);

      // B gets exactly what an unknown id gets; only A is told it is paused (the host's 409).
      const unknown = await call('tok-B', 'POST', '/functions/fn-no-such-id/invoke', { input: {} });
      const bInvoke = await call('tok-B', 'POST', `/functions/${id}/invoke`, { input: {} });
      expect({ status: bInvoke.status, paused: /paused/i.test(JSON.stringify(bInvoke.body)) }).toEqual({
        status: unknown.status,
        paused: false,
      });
      expect(bInvoke.status).toBe(404);
      expect((await call('tok-A', 'POST', `/functions/${id}/invoke`, { input: {} })).status).toBe(409);
      expect(host.runs.filter((r) => r.functionId === id)).toEqual([]);

      expect((await call('tok-A', 'POST', `/functions/${id}/resume`)).status).toBe(201);
      expect((await call('tok-A', 'POST', `/functions/${id}/invoke`, { input: {} })).status).toBe(201);
    });

    it("a same-name deploy by B is B's own function and leaves A's untouched", async () => {
      const a = await call('tok-A', 'POST', '/functions', { name: 'greet', code: 'ALICE' });
      const b = await call('tok-B', 'POST', '/functions', { name: 'greet', code: 'BOB' });
      expect(b.status).toBe(201);
      expect(b.body.functionId).not.toBe(a.body.functionId);
      expect(host.fns.get(a.body.functionId)).toMatchObject({ code: 'ALICE', deployingCustomer: `xrpl:${SESSIONS['tok-A'].customerAddress}` });
      expect((await call('tok-A', 'GET', `/functions/${a.body.functionId}/code`)).body.code).toBe('ALICE');
      expect((await call('tok-B', 'GET', `/functions/${a.body.functionId}`)).status).toBe(404);
      const bList = (await call('tok-B', 'GET', '/functions')).body.functions.map((f: any) => f.functionId);
      expect(bList).toContain(b.body.functionId);
      expect(bList).not.toContain(a.body.functionId);
    });
  });

  describe('entities: GET /entities/:id reads as the caller', () => {
    beforeAll(() => {
      host.entities.set('ent-A2', { entityId: 'ent-A2', entityType: 'account', ownerWallet: SESSIONS['tok-A'].customerAddress });
      host.entities.set('ent-APP', { entityId: 'ent-APP', entityType: 'account', ownerWallet: OWNER });
    });

    it("A reads A's entity; B gets 404 for it; nobody reaches the app's own entity through this route", async () => {
      expect((await call('tok-A', 'GET', '/entities/ent-A2')).status).toBe(200);
      expect((await call('tok-B', 'GET', '/entities/ent-A2')).status).toBe(404);
      expect((await call('tok-A', 'GET', '/entities/ent-APP')).status).toBe(404);
    });
  });

  describe('entity owner routes act AS the caller: their bearer is the Authorization, never the app', () => {
    beforeAll(() => {
      host.entities.set('ent-A3', { entityId: 'ent-A3', entityType: 'account', ownerWallet: SESSIONS['tok-A'].customerAddress });
      host.entities.set('ent-A4', { entityId: 'ent-A4', entityType: 'account', ownerWallet: SESSIONS['tok-A'].customerAddress });
      host.entities.set('ent-B4', { entityId: 'ent-B4', entityType: 'account', ownerWallet: SESSIONS['tok-B'].customerAddress });
    });

    /**
     * Whom the host takes a request to act for, by the fake host's rules: a read
     * (by id, or the list) is scoped by the forwarded customer; the other
     * entity-tier routes take the owner from `Authorization` (the app's bearer
     * is the app itself).
     */
    const actingAs = (r: Seen): string | undefined => {
      if (r.method === 'GET' && r.path.startsWith('/api/v3/baas/entities')) return r.headers['x-customer-session-token'];
      const auth = r.headers['authorization'];
      return auth && auth !== APP_BEARER ? auth.replace(/^Bearer /, '') : 'the app itself';
    };
    const expectAllActAsA = (name: string) => {
      const calls = hostCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const r of calls) {
        expect({ route: name, to: `${r.method} ${r.path}`, as: actingAs(r) }).toEqual({
          route: name,
          to: `${r.method} ${r.path}`,
          as: 'tok-A',
        });
      }
    };

    it.each([
      { name: 'entities list', method: 'GET', path: '/entities', body: undefined as unknown },
    ])('$name', async ({ name, method, path, body }) => {
      const res = await call('tok-A', method, path, body);
      expect({ name, status: res.status, served: res.status < 400 }).toEqual({ name, status: res.status, served: true });
      expectAllActAsA(name);
    });

    it("entities delete: A deletes A's own entity on the host, acting as A", async () => {
      expect((await call('tok-A', 'DELETE', '/entities/ent-A3')).status).toBe(200);
      expectAllActAsA('entities delete');
      expect(host.entities.has('ent-A3')).toBe(false);
    });

    it("B lists only B's entities and cannot delete A's (404, A's entity untouched)", async () => {
      const listed = await call('tok-B', 'GET', '/entities');
      expect(listed.status).toBe(200);
      expect(listed.body.entities.map((e: { entityId: string }) => e.entityId)).toEqual(['ent-B4']);
      expect((await call('tok-B', 'DELETE', '/entities/ent-A4')).status).toBe(404);
      expect(host.entities.has('ent-A4')).toBe(true);
    });
  });

  describe('platform-paid writes are the app owner\'s, never a customer\'s', () => {
    const ownerRoutes: Array<[string, string, unknown]> = [
      ['/api/accounts', 'POST', { chain: 'xrpl', templateId: 'autonomous-treasury' }],
      ['/api/tokens', 'POST', { chain: 'xrpl', name: 'Wire', symbol: 'WIR', decimals: 6, initialSupply: '1000', type: 'fungible' }],
      ['/rules/publish', 'POST', { rule: { version: '3.0', type: 'account', operations: { transfer: { enabled: true } } } }],
    ];

    it.each(ownerRoutes)('%s: a customer is refused (403) before anything reaches the host', async (path, method, body) => {
      const res = await call('tok-A', method, path, body);
      expect(res.status).toBe(403);
      expect(hostCalls()).toEqual([]);
    });

    it.each(ownerRoutes)("%s: the owner's calls are the app's own — no customer header, no sponsor header", async (path, method, body) => {
      const res = await call('tok-OWNER', method, path, body);
      expect(res.status).toBe(201);
      const calls = hostCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const r of calls) {
        expect({ to: `${r.method} ${r.path}`, customer: r.headers['x-customer-session-token'] }).toEqual({
          to: `${r.method} ${r.path}`,
          customer: undefined,
        });
        expect(r.headers['x-platform-paid-sponsor']).toBeUndefined();
        expect(r.headers['authorization']).toBe(APP_BEARER);
      }
    });

    it('GET /rules/templates for a customer lists the gallery the app published at boot, and publishes nothing', async () => {
      const before = host.rules.length;
      const res = await call('tok-A', 'GET', '/rules/templates');
      expect(res.status).toBe(200);
      expect(res.body.templates.length).toBeGreaterThan(0);
      // Each template's ruleRef is one the boot publish received — not one a later route published.
      const refs: string[] = res.body.templates.map((t: { ruleRef: { consensusTimestamp: string } }) => t.ruleRef.consensusTimestamp);
      expect(refs.filter((ts) => !bootPublishedRefs.has(ts))).toEqual([]);
      expect(bootPublishedRefs.size).toBeGreaterThan(0);
      expect(host.rules.length).toBe(before);
      expect(hostCalls().filter((r) => r.path === '/api/v3/baas/rules/publish')).toEqual([]);
    });
  });

  // boilerplate #2. /api/accounts and /api/tokens pay with `fundWith`
  // (prepare → fundWith → execute) from the app's own key. The app holds only an
  // XRPL key, so it pays on xrpl, signing the funding Payment itself, and
  // refuses every other chain before anything reaches the host.
  describe('app-paid creates: the app funds XRPL with its own key, and nothing else (#2)', () => {
    const appPaid = [
      ['/api/accounts', 'account', { chain: 'xrpl', templateId: 'autonomous-treasury' }],
      ['/api/tokens', 'token', { chain: 'xrpl', name: 'Paid', symbol: 'PAY', decimals: 6, initialSupply: '1', type: 'fungible' }],
    ] as const;

    afterEach(() => {
      host.tamperFunding = undefined;
    });

    it.each(appPaid)('%s on xrpl: prepare names the app as payer, the app signs exactly the funding Payment, execute relays it', async (path, entity, body) => {
      const res = await call('tok-OWNER', 'POST', path, body);
      expect(res.status).toBe(201);
      expect(res.body.entityId).toBeDefined();

      const prepare = hostCalls().find((r) => r.path === '/api/v3/baas/entities/prepare-create');
      expect(prepare?.body).toMatchObject({ entityType: entity, chain: 'xrpl', payerAccountId: OWNER });
      expect(prepare?.body).not.toHaveProperty('fundWith');

      const execute = hostCalls().find((r) => r.path === '/api/v3/baas/entities/execute-create');
      const blob: string = execute?.body?.signedFundingBlob;
      expect(typeof blob).toBe('string');
      expect(decode(blob)).toMatchObject({
        TransactionType: 'Payment',
        Account: OWNER,
        Destination: NEW_ENTITY,
        Amount: xrpToDrops(RESERVE_XRP),
        SigningPubKey: APP_WALLET.publicKey,
      });
      expect(verifySignature(blob, APP_WALLET.publicKey)).toBe(true);
    });

    it.each([
      ['/api/accounts', 'account', { templateId: 'autonomous-treasury' }],
      ['/api/tokens', 'token', { name: 'Paid', symbol: 'PAY', decimals: 6, initialSupply: '1', type: 'fungible' }],
    ] as const)('%s with no chain defaults to xrpl, the one chain the app pays on', async (path, entity, body) => {
      const res = await call('tok-OWNER', 'POST', path, body);
      expect(res.status).toBe(201);
      const prepare = hostCalls().find((r) => r.path === '/api/v3/baas/entities/prepare-create');
      expect(prepare?.body).toMatchObject({ entityType: entity, chain: 'xrpl', payerAccountId: OWNER });
    });

    it.each([
      ['/api/accounts', 'account', { chain: 'hedera', templateId: 'autonomous-treasury' }],
      ['/api/tokens', 'token', { chain: 'hedera', name: 'Paid', symbol: 'PAY', decimals: 6, initialSupply: '1', type: 'fungible' }],
    ] as const)('%s on hedera: 400 naming prepare/finalize before anything reaches the host (no rule publish, no DKG)', async (path, entity, body) => {
      // The rule lookups are spied, not just the host traffic: the xrpl case above
      // has already cached the token ruleRef, so a publish that ran first would
      // still send nothing to the host.
      const rulePublish = jest.spyOn(BaasService.prototype, 'getOrPublishRuleRef');
      const templatePublish = jest.spyOn(AccountTemplatesService.prototype, 'ensurePublished');
      try {
        const res = await call('tok-OWNER', 'POST', path, body);
        expect(res.status).toBe(400);
        expect(res.body.message).toContain(`/entities/prepare-${entity}`);
        expect(hostCalls()).toEqual([]);
        expect(rulePublish).not.toHaveBeenCalled();
        expect(templatePublish).not.toHaveBeenCalled();
      } finally {
        rulePublish.mockRestore();
        templatePublish.mockRestore();
      }
    });

    it.each([
      ['a payment to another address', 'not to the entity address', (tx: Record<string, unknown>) => ({ ...tx, Destination: Wallet.fromEntropy(new Uint8Array(16).fill(3)).classicAddress })],
      ['more than the declared reserve', 'reserve the prepare stated', (tx: Record<string, unknown>) => ({ ...tx, Amount: xrpToDrops('500') })],
      ['a payment from someone else', 'not by this wallet', (tx: Record<string, unknown>) => ({ ...tx, Account: Wallet.fromEntropy(new Uint8Array(16).fill(4)).classicAddress })],
      ['a fee that burns the treasury', 'drop ceiling', (tx: Record<string, unknown>) => ({ ...tx, Fee: xrpToDrops('50') })],
      ['an AccountDelete that sweeps the app wallet', 'is a AccountDelete, not a Payment', (tx: Record<string, unknown>) => ({ TransactionType: 'AccountDelete', Account: tx.Account, Destination: tx.Destination, Fee: tx.Fee, Sequence: tx.Sequence, SigningPubKey: '' })],
      // Each case below differs from the real funding Payment in one respect only, so one check alone must catch it.
      [
        "a cross-currency payment that spends the app's issued balances",
        'carries field(s) a funding Payment never has: SendMax, Paths',
        (tx: Record<string, unknown>) => ({
          ...tx,
          SendMax: { currency: 'USD', issuer: Wallet.fromEntropy(new Uint8Array(16).fill(5)).classicAddress, value: '1000000' },
          Paths: [[{ account: Wallet.fromEntropy(new Uint8Array(16).fill(5)).classicAddress }]],
        }),
      ],
      ['an escrow of the reserve instead of a payment', 'is a EscrowCreate, not a Payment', (tx: Record<string, unknown>) => ({ ...tx, TransactionType: 'EscrowCreate', FinishAfter: 900000000 })],
    ])('a prepare that returns %s is refused: the app signs nothing and execute is never called', async (_case, reason, tamper) => {
      host.tamperFunding = tamper;
      const res = await call('tok-OWNER', 'POST', '/api/accounts', { chain: 'xrpl', templateId: 'autonomous-treasury' });
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('refused the prepared tx');
      // Pinned to the one check that catches it, so no case passes on another's refusal.
      expect(res.body.message).toContain(reason);
      expect(hostCalls().filter((r) => r.path === '/api/v3/baas/entities/execute-create')).toEqual([]);
    });

    it('an aborted prepare is a 409 naming the operation: the app signs nothing and execute is never called', async () => {
      host.abortOperations = true;
      try {
        const res = await call('tok-OWNER', 'POST', '/api/accounts', { chain: 'xrpl', templateId: 'autonomous-treasury' });
        expect(res.status).toBe(409);
        expect(res.body.message).toContain('Aborted (operationId');
        const prepare = hostCalls().find((r) => r.path === '/api/v3/baas/entities/prepare-create');
        expect(prepare?.body).toMatchObject({ wait: false, idempotencyKey: expect.any(String) });
        expect(res.body.data.operationId).toBe(host.opKeys.get(prepare?.body.idempotencyKey));
        expect(hostCalls().filter((r) => r.path === '/api/v3/baas/entities/execute-create')).toEqual([]);
      } finally {
        host.abortOperations = false;
      }
    });

    it.each([
      ['/entities/create-account', 'account', { chain: 'xrpl', ruleRef: { chain: 'xrpl', topicId: '0.0.1', consensusTimestamp: 'ts-1' } }],
      ['/entities/create-token', 'token', { chain: 'xrpl', name: 'T', symbol: 'TT', decimals: 6, initialSupply: '1', ruleRef: { chain: 'xrpl', topicId: '0.0.1', consensusTimestamp: 'ts-1' } }],
      ['/entities/create-account', 'account', { chain: 'solana', ruleRef: { chain: 'solana', topicId: '0.0.1', consensusTimestamp: 'ts-1' } }],
      ['/entities/create-token', 'token', { chain: 'stellar', name: 'T', symbol: 'TT', decimals: 6, initialSupply: '1', ruleRef: { chain: 'stellar', topicId: '0.0.1', consensusTimestamp: 'ts-1' } }],
    ] as const)('%s on a chain whose payer funds the reserve, for a customer: 400 naming prepare/finalize, nothing reaches the host', async (path, entity, body) => {
      const res = await call('tok-A', 'POST', path, body);
      expect(res.status).toBe(400);
      expect(res.body.message).toContain(`/entities/prepare-${entity}`);
      expect(hostCalls()).toEqual([]);
    });
  });

  describe('every entity create for a customer goes out AS THE APP, vouched and sponsored', () => {
    const A = SESSIONS['tok-A'].customerAddress;
    const xrplRef = { chain: 'xrpl', topicId: '0.0.1', consensusTimestamp: 'ts-1' };
    const hederaRef = { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1.1' };
    /** A synchronous agent create is served on polkadot / bitcoin only (SDK 14). */
    const polkadotRef = { chain: 'polkadot', topicId: '0.0.1', consensusTimestamp: '1.2' };
    let nonce = 0;
    /** An agent creation intent as A's wallet signs it (the app never verifies the signature; the host does). */
    const intentFor = (owner: string) => ({
      message: JSON.stringify({
        appId: APP_ID,
        network: 'testnet',
        entityType: 'agent',
        chain: 'xrpl',
        requestNonce: `n-${++nonce}`,
        ruleHash: 'h',
        owner,
        ownerChain: 'xrpl',
        iat: 1,
        exp: 2,
      }),
      signature: 'sig',
    });
    const agentBody = () => ({
      primaryChain: 'xrpl',
      ruleRef: xrplRef,
      name: 'Bot',
      payerAccountId: A,
      creationIntent: intentFor(A),
    });

    /**
     * Every host call is the app's bearer vouching for A, and sponsors A on the
     * platform-paid ones. `execute-create` is claim-tier, not platform-paid
     * (develop entities.controller.ts: no `@PlatformPaidWrite` on it), so it
     * carries no sponsor. The SDK (12) waits on a create by polling
     * `GET /operations/:id`, a scope-tier read: still the app's bearer, with A
     * named by the session token.
     */
    const expectAllSponsoredForA = (name: string) => {
      const calls = hostCalls();
      expect(calls.length).toBeGreaterThan(0);
      for (const r of calls) {
        if (r.method === 'GET' && r.path.startsWith('/api/v3/baas/operations/')) {
          expect({
            route: name,
            to: `${r.method} ${r.path}`,
            authorization: r.headers['authorization'],
            token: r.headers['x-customer-session-token'],
          }).toEqual({ route: name, to: `${r.method} ${r.path}`, authorization: APP_BEARER, token: 'tok-A' });
          continue;
        }
        expect({
          route: name,
          to: `${r.method} ${r.path}`,
          authorization: r.headers['authorization'],
          claim: r.headers['x-customer-session-claim'],
          sponsor: r.headers['x-platform-paid-sponsor'],
        }).toEqual({
          route: name,
          to: `${r.method} ${r.path}`,
          authorization: APP_BEARER,
          claim: 'tok-A',
          sponsor: r.path === '/api/v3/baas/entities/execute-create' ? undefined : 'app',
        });
      }
    };

    it.each([
      ['/entities/create-token', () => ({ chain: 'hedera', name: 'T', symbol: 'T', decimals: 0, initialSupply: '0', ruleRef: hederaRef })],
      ['/entities/create-account', () => ({ chain: 'hedera', ruleRef: hederaRef })],
      ['/entities/create-topic', () => ({ chain: 'hedera', ruleRef: hederaRef })],
      ['/entities/create-agent', () => ({ primaryChain: 'polkadot', ruleRef: polkadotRef, name: 'Bot', creationIntent: intentFor(A) })],
      ['/entities/prepare-account', () => ({ chain: 'xrpl', ruleRef: xrplRef, payerAccountId: A })],
      [
        '/entities/prepare-token',
        () => ({ chain: 'xrpl', name: 'T', symbol: 'TT', decimals: 6, initialSupply: '1', ruleRef: xrplRef, payerAccountId: A }),
      ],
      ['/entities/prepare-agent', agentBody],
    ])('%s: served, and sent under the app bearer with A vouched + sponsored', async (path, body) => {
      const res = await call('tok-A', 'POST', path, body());
      expect({ path, status: res.status, served: res.status < 400 }).toEqual({ path, status: res.status, served: true });
      expectAllSponsoredForA(path);
    });

    it.each([
      ['account', '/entities/prepare-account', '/entities/finalize-account', () => ({ chain: 'xrpl', ruleRef: xrplRef, payerAccountId: A })],
      [
        'token',
        '/entities/prepare-token',
        '/entities/finalize-token',
        () => ({ chain: 'xrpl', name: 'T', symbol: 'TT', decimals: 6, initialSupply: '1', ruleRef: xrplRef, payerAccountId: A }),
      ],
      ['agent', '/entities/prepare-agent', '/entities/finalize-agent', agentBody],
    ])('%s two-phase: the finalize is relayed the same way and reaches the draft the prepare bound', async (type, prepare, finalize, body) => {
      const prepared = await call('tok-A', 'POST', prepare, body());
      expect(prepared.status).toBeLessThan(400);
      seen.length = 0;
      const done = await call('tok-A', 'POST', finalize, { entityId: prepared.body.entityId, chain: 'xrpl', signedFundingBlob: 'signed' });
      expect({ finalize, status: done.status }).toEqual({ finalize, status: 201 });
      expect(done.body.entityId).toBe(prepared.body.entityId);
      if (type === 'agent') {
        // A finalized agent comes back with the registry's agentId, never its entityId.
        expect(registryAgentId(prepared.body.entityId)).toBeDefined();
        expect(done.body.agentId).toBe(registryAgentId(prepared.body.entityId));
      }
      expectAllSponsoredForA(finalize);
    });

    it.each([
      ['account', () => ({ chain: 'xrpl', ruleRef: xrplRef, payerAccountId: A })],
      ['token', () => ({ chain: 'xrpl', name: 'T', symbol: 'TT', decimals: 6, initialSupply: '1', ruleRef: xrplRef, payerAccountId: A })],
      ['agent', agentBody],
    ])("%s two-phase: B cannot finalize A's draft, and A still can", async (type, body) => {
      const prepared = await call('tok-A', 'POST', `/entities/prepare-${type}`, body());
      const finalize = { entityId: prepared.body.entityId, chain: 'xrpl', signedFundingBlob: 'signed' };
      seen.length = 0;
      const refused = await call('tok-B', 'POST', `/entities/finalize-${type}`, finalize);
      expect(refused.status).toBe(404);
      expect(refused.body.message).toBe(`entity ${finalize.entityId} not found`);
      expect(hostCalls()).toEqual([]);
      expect((await call('tok-A', 'POST', `/entities/finalize-${type}`, finalize)).status).toBe(201);
    });

    it('a finalized agent the host returns without its registry agentId is a 502 naming the operation', async () => {
      const prepared = await call('tok-A', 'POST', '/entities/prepare-agent', agentBody());
      expect(prepared.status).toBeLessThan(400);
      expect(registryAgentId(prepared.body.entityId)).toBeDefined();
      host.omitAgentId = true;
      try {
        const done = await call('tok-A', 'POST', '/entities/finalize-agent', {
          entityId: prepared.body.entityId,
          chain: 'xrpl',
          signedFundingBlob: 'signed',
        });
        expect(done.status).toBe(502);
        expect(done.body.message).toContain(`unusable result (operationId ${prepared.body.entityId})`);
        expect(done.body.data).toEqual({ operationId: prepared.body.entityId, status: 'finalized', isRetryable: false });
        expect(hostCalls().filter((r) => r.path === '/api/v3/baas/entities/execute-create')).toHaveLength(1);
      } finally {
        host.omitAgentId = false;
      }
    });

    it.each([
      ['/entities/create-agent', { primaryChain: 'polkadot', ruleRef: polkadotRef, name: 'Bot' }],
      ['/entities/prepare-agent', { primaryChain: 'xrpl', ruleRef: xrplRef, name: 'Bot', payerAccountId: A }],
    ])("%s: the agent is A's, made under A's signed intent; without one it is a 400 and nothing reaches the host", async (path, bare) => {
      const intent = intentFor(A);
      const res = await call('tok-A', 'POST', path, { ...bare, creationIntent: intent });
      expect(res.status).toBeLessThan(400);
      const expectedId = deriveIntentEntityId(JSON.parse(intent.message));
      expect(res.body.entityId).toBe(expectedId);
      expect(host.entities.get(expectedId)?.ownerWallet).toBe(A);
      const sent = hostCalls().find((r) => r.method === 'POST');
      expect(sent?.body?.creationIntent).toEqual(intent);

      seen.length = 0;
      const refused = await call('tok-A', 'POST', path, bare);
      expect(refused.status).toBe(400);
      expect(hostCalls()).toEqual([]);
    });
  });

  describe("validator-direct token admin and transfers act as the app: the owner's only", () => {
    const routes: Array<[string, unknown, (typeof VALIDATOR_METHODS)[number]]> = [
      ['/api/tokens/xrpl/TOK/mint', { amount: '1000000' }, 'mintToken'],
      ['/api/tokens/xrpl/TOK/burn', { amount: '1' }, 'burnToken'],
      ['/api/tokens/xrpl/TOK/pause', undefined, 'pauseToken'],
      ['/api/tokens/xrpl/TOK/unpause', undefined, 'unpauseToken'],
      ['/api/tokens/xrpl/TOK/freeze', { accountId: 'rVictim' }, 'restrictAccount'],
      ['/api/tokens/xrpl/TOK/unfreeze', { accountId: 'rVictim' }, 'unrestrictAccount'],
      ['/api/tokens/xrpl/TOK/kyc/enable', { accountId: 'rVictim' }, 'enableCompliance'],
      ['/api/tokens/xrpl/TOK/kyc/disable', { accountId: 'rVictim' }, 'disableCompliance'],
      ['/api/tokens/xrpl/TOK/wipe', { accountId: 'rVictim', amount: '1000' }, 'wipeFromAccount'],
      ['/api/transfers', { chain: 'xrpl', from: 'rVictim', to: 'rThief', amount: '1000' }, 'transfer'],
    ];

    beforeEach(() => {
      for (const m of Object.values(validator)) m.mockClear();
    });

    it.each(routes)('%s: a customer is refused (403) and the validator is never called', async (path, body) => {
      const res = await call('tok-B', 'POST', path, body);
      expect(res.status).toBe(403);
      for (const m of VALIDATOR_METHODS) expect({ m, calls: validator[m].mock.calls.length }).toEqual({ m, calls: 0 });
    });

    it.each(routes)("%s: the app's owner reaches the validator", async (path, body, method) => {
      const res = await call('tok-OWNER', 'POST', path, body);
      expect(res.status).toBe(201);
      expect(validator[method]).toHaveBeenCalledTimes(1);
    });
  });

  // The dapp signs its customer in against the host directly, through the SDK's
  // light `@hsuite/smart-engines-sdk/customer-session` client. The backend's
  // old challenge/verify relay is gone; it must not come back.
  it.each(['challenge', 'verify'])('POST /api/customer-session/%s is not a route (404), and nothing reaches the host', async (leg) => {
    const res = await call(undefined, 'POST', `/api/customer-session/${leg}`, { chain: 'xrpl', address: 'rAliceXXXXXXXXXXXXXXXXXXXXXXXXXXX' });
    expect(res.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it('no bearer is a 401 at the guard: nothing reaches the host', async () => {
    expect((await call(undefined, 'GET', '/functions')).status).toBe(401);
    expect((await call(undefined, 'GET', '/entities/ent-A')).status).toBe(401);
    expect(seen).toEqual([]);
  });
});
