import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CustomerSessionGuard } from '../../auth/customer-session.guard';
import { BaasController } from '../baas.controller';
import { BaasService } from '../baas.service';
import { BaasStoreService } from '../baas-store.service';

/**
 * Customer data scoping, app half: every fork of
 * this template served all of its customers from ONE namespace.
 *
 * Driven over real HTTP through the app's own guard, controller and
 * `BaasService`, against a fake host that behaves like the smart-host: a call
 * carrying a customer session (`forCustomer(token)` or `{ customerToken }`) is
 * scoped to that customer, and an identity-less call addresses the app's one
 * shared pool — what a host with no `customerScope: 'strict'` does today. So
 * the only thing standing between customer A and customer B is whether this
 * app forwards the caller on every data-plane call, and whether it ever
 * serves a cluster-mode customer from its single in-memory store.
 */

const SESSIONS: Record<string, string> = { 'tok-A': 'rAliceWallet', 'tok-B': 'rBobWallet' };

type Row = { _id: string; data: Record<string, unknown>; createdAt: number; updatedAt: number; version: number; owner: string | null };

class FakeHost {
  /** Every data-plane call, with the customer identity it carried (null = the app acting as itself). */
  readonly calls: Array<{ plane: string; op: string; customer: string | null }> = [];
  /** When true every data-plane call fails with no answer (network down). */
  down = false;
  private readonly rows = new Map<string, Row>();
  private readonly files: Array<{ cid: string; filename: string; owner: string | null }> = [];
  private readonly messages: Array<{ channel: string; data: Record<string, unknown>; owner: string | null }> = [];
  private seq = 0;

  private record(plane: string, op: string, customer: string | null): void {
    this.calls.push({ plane, op, customer });
    if (this.down) throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:3100'), { code: 'ECONNREFUSED' });
  }

  /** A row as the host answers it — the owner binding is server-side only. */
  private wire({ owner: _owner, ...row }: Row): Omit<Row, 'owner'> {
    return row;
  }

  private notFound(): Error {
    return Object.assign(new Error('Document not found'), { name: 'SdkHttpError', statusCode: 404 });
  }

  private db(customer: string | null) {
    const visible = (row: Row | undefined): row is Row => Boolean(row) && row!.owner === customer;
    return {
      insert: async (collection: string, document: Record<string, unknown>) => {
        this.record('db', 'insert', customer);
        const now = Date.now();
        const row: Row = { _id: `doc-${++this.seq}`, data: document, createdAt: now, updatedAt: now, version: 1, owner: customer };
        this.rows.set(`${collection}/${row._id}`, row);
        return { document: this.wire(row), stateTransition: { operation: 'insert', documentId: row._id } };
      },
      find: async (collection: string, query?: Record<string, unknown>) => {
        this.record('db', 'find', customer);
        const documents = [...this.rows.entries()]
          .filter(([key, row]) => key.startsWith(`${collection}/`) && visible(row))
          .map(([, row]) => row)
          .filter((row) => !query?._id || row._id === query._id)
          .map((row) => this.wire(row));
        return { documents, total: documents.length };
      },
      update: async (collection: string, id: string, updates: Record<string, unknown>) => {
        this.record('db', 'update', customer);
        const row = this.rows.get(`${collection}/${id}`);
        if (!visible(row)) throw this.notFound();
        row.data = { ...updates };
        row.updatedAt = Date.now();
        row.version += 1;
        return { document: this.wire(row), stateTransition: { operation: 'update', documentId: id } };
      },
      delete: async (collection: string, id: string) => {
        this.record('db', 'delete', customer);
        const row = this.rows.get(`${collection}/${id}`);
        if (!visible(row)) throw this.notFound();
        this.rows.delete(`${collection}/${id}`);
        return { deleted: true, stateTransition: { operation: 'delete', documentId: id } };
      },
      getDocumentProof: async (...args: string[]) => {
        this.record('db', 'getDocumentProof', customer);
        const [collection, id] = args.length > 1 ? args : ['', args[0]];
        const row = [...this.rows.entries()].find(([key]) => key.endsWith(`/${id}`) && (!collection || key.startsWith(`${collection}/`)))?.[1];
        if (!visible(row)) throw this.notFound();
        const proof = { root: 'r', leaf: 'l', siblings: [], path: [] };
        return { proof, exists: true };
      },
    };
  }

  private storage(customer: string | null) {
    return {
      upload: async (_file: Buffer, filename: string) => {
        this.record('storage', 'upload', customer);
        const entry = { cid: `Qm${++this.seq}`, filename, owner: customer };
        this.files.push(entry);
        return { cid: entry.cid, filename };
      },
      listFiles: async () => {
        this.record('storage', 'listFiles', customer);
        return { files: this.files.filter((f) => f.owner === customer).map(({ cid, filename }) => ({ cid, filename })) };
      },
      delete: async (cid: string) => {
        this.record('storage', 'delete', customer);
        const i = this.files.findIndex((f) => f.cid === cid && f.owner === customer);
        if (i < 0) throw this.notFound();
        this.files.splice(i, 1);
        return { success: true };
      },
      downloadWithMeta: async (cid: string) => {
        this.record('storage', 'downloadWithMeta', customer);
        if (!this.files.some((f) => f.cid === cid && f.owner === customer)) throw this.notFound();
        return { bytes: new Uint8Array([1]), contentType: 'text/plain' };
      },
    };
  }

  private messaging(customer: string | null) {
    return {
      publish: async (channel: string, data: Record<string, unknown>) => {
        this.record('messaging', 'publish', customer);
        this.messages.push({ channel, data, owner: customer });
        return { messageId: `m-${++this.seq}`, channel };
      },
      getHistory: async (channel: string) => {
        this.record('messaging', 'getHistory', customer);
        return { messages: this.messages.filter((m) => m.channel === channel && m.owner === customer).map(({ channel: c, data }) => ({ channel: c, data })) };
      },
    };
  }

  /**
   * Route a sub-client call by the identity it carries: the per-call
   * `{ customerToken }` the SDK forwards as `X-Customer-Session-Token` (always
   * the LAST argument), otherwise the identity of the view it was made on.
   */
  private viewFor(viewCustomer: string | null) {
    const routed = <T extends Record<string, (...a: any[]) => Promise<unknown>>>(make: (c: string | null) => T): T =>
      new Proxy({} as T, {
        get: (_t, method: string) => (...args: unknown[]) => {
          const last = args[args.length - 1] as { customerToken?: string } | undefined;
          const perCall = last && typeof last === 'object' && 'customerToken' in last ? last.customerToken ?? null : null;
          return make(perCall ?? viewCustomer)[method](...args);
        },
      });
    return {
      db: routed((c) => this.db(c)),
      storage: routed((c) => this.storage(c)),
      messaging: routed((c) => this.messaging(c)),
    };
  }

  client(): unknown {
    return {
      ...this.viewFor(null),
      forCustomer: (token: string) => {
        if (!token) throw new Error('forCustomer requires a customer token');
        return this.viewFor(token);
      },
      customerSession: {
        validate: async (bearer: string) => {
          const address = SESSIONS[bearer];
          if (!address) throw Object.assign(new Error('invalid session'), { statusCode: 401 });
          return { appId: 'app-under-test', customerChain: 'xrpl', customerAddress: address };
        },
      },
    };
  }
}

describe('customer data scoping — the app forwards the customer on every data-plane call', () => {
  let app: INestApplication;
  let base: string;
  let host: FakeHost;

  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, text, json: text ? (JSON.parse(text) as any) : undefined };
  };

  beforeEach(async () => {
    host = new FakeHost();
    const baas = new BaasService(new ConfigService({}));
    const moduleRef = await Test.createTestingModule({
      controllers: [BaasController],
      providers: [
        BaasStoreService,
        { provide: BaasService, useValue: baas },
        { provide: APP_GUARD, useClass: CustomerSessionGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    // Cluster mode: registered against the (fake) host.
    (baas as unknown as { client: unknown }).client = host.client();
    (baas as unknown as { appId: string }).appId = 'app-under-test';
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterEach(async () => {
    await app.close();
  });

  it('customer B cannot list, read, update or delete customer A\'s record, and every db call carries the caller', async () => {
    const created = await call('POST', '/baas/db/notes', 'tok-A', { secret: 'owned-by-A' });
    expect(created.status).toBe(201);
    const id: string = created.json.id;
    expect(id).toBeTruthy();

    const listB = await call('GET', '/baas/db/notes', 'tok-B');
    expect(listB.status).toBe(200);
    expect(listB.text).not.toContain('owned-by-A');
    expect(listB.text).not.toContain(id);

    const readB = await call('GET', `/baas/db/notes/${id}`, 'tok-B');
    expect(readB.status).toBe(404);
    expect(readB.text).not.toContain('owned-by-A');

    const updateB = await call('PUT', `/baas/db/notes/${id}`, 'tok-B', { secret: 'overwritten-by-B' });
    expect(updateB.status).toBe(404);

    const deleteB = await call('DELETE', `/baas/db/notes/${id}`, 'tok-B');
    expect(deleteB.status).toBe(404);

    // A's record is intact and still A's.
    const readA = await call('GET', `/baas/db/notes/${id}`, 'tok-A');
    expect(readA.status).toBe(200);
    expect(readA.json.data).toEqual({ secret: 'owned-by-A' });
    const listA = await call('GET', '/baas/db/notes', 'tok-A');
    expect(listA.text).toContain('owned-by-A');

    // No db call ran as the app itself: each one carried the token of the
    // customer whose request it served.
    const dbCalls = host.calls.filter((c) => c.plane === 'db');
    expect(dbCalls.length).toBeGreaterThanOrEqual(7);
    expect(dbCalls.filter((c) => c.customer === null)).toEqual([]);
    expect(dbCalls.map((c) => c.customer)).toEqual([
      'tok-A', // POST
      'tok-B', // list
      'tok-B', // read
      'tok-B', // update
      'tok-B', // delete
      'tok-A', // read
      'tok-A', // list
    ]);
  });

  it('a cluster outage is an honest 503 — never a shared in-memory namespace for cluster-mode customers', async () => {
    host.down = true;

    const created = await call('POST', '/baas/db/notes', 'tok-A', { secret: 'written-while-down-by-A' });
    const listB = await call('GET', '/baas/db/notes', 'tok-B');
    const published = await call('POST', '/baas/messaging/publish', 'tok-A', { topic: 'a-private', payload: 'for-A-only' });
    const historyB = await call('GET', '/baas/messaging/a-private/history', 'tok-B');
    const filesB = await call('GET', '/baas/storage', 'tok-B');

    // Nothing A wrote during the outage reaches B.
    expect(listB.text).not.toContain('written-while-down-by-A');
    expect(historyB.text).not.toContain('for-A-only');
    // And nothing pretends to have been written: the cluster did not answer.
    expect(created.status).toBe(503);
    expect(listB.status).toBe(503);
    expect(published.status).toBe(503);
    expect(historyB.status).toBe(503);
    expect(filesB.status).toBe(503);
  });

  it('storage and messaging calls carry the caller too', async () => {
    const form = new FormData();
    form.append('file', new Blob(['A only']), 'a.txt');
    const uploaded = await fetch(`${base}/baas/storage/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer tok-A' },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const filesB = await call('GET', '/baas/storage', 'tok-B');
    expect(filesB.text).not.toContain('a.txt');

    await call('POST', '/baas/messaging/publish', 'tok-A', { topic: 'a-private', payload: 'for-A-only' });
    const historyB = await call('GET', '/baas/messaging/a-private/history', 'tok-B');
    expect(historyB.text).not.toContain('for-A-only');

    const calls = host.calls.filter((c) => c.plane !== 'db');
    expect(calls.map((c) => `${c.plane}.${c.op}:${c.customer}`)).toEqual([
      'storage.upload:tok-A',
      'storage.listFiles:tok-B',
      'messaging.publish:tok-A',
      'messaging.getHistory:tok-B',
    ]);
  });
});
