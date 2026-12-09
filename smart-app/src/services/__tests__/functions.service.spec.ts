import { createHash } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ForbiddenException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { FunctionsService } from '../functions.service';
import { FunctionsStoreService } from '../functions-store.service';

/**
 * Unit coverage for the smart-app's functions bridge.
 *
 * Cluster mode: every call goes to the host AS the calling customer (their
 * session bearer is forwarded on each one), and the host's
 * answer is the only answer: a cluster failure is an error, never the
 * in-memory store, which is ONE namespace shared by every caller.
 *
 * Open mode: the in-memory store serves everything.
 */
describe('FunctionsService (smart-app)', () => {
  let baas: any;
  let store: any;
  let service: FunctionsService;

  beforeEach(() => {
    baas = {
      isRegistered: jest.fn().mockReturnValue(true),
      functionsDeploy: jest.fn(),
      functionsList: jest.fn(),
      functionsGet: jest.fn(),
      functionsGetCode: jest.fn(),
      functionsInvoke: jest.fn(),
      functionsEval: jest.fn(),
      functionsLogs: jest.fn(),
      functionsDelete: jest.fn(),
    };
    store = {
      deploy: jest.fn().mockReturnValue({ functionId: 'mem-1', name: 'x', runtime: 'nodejs20', status: 'active', triggers: [], resources: {}, createdAt: '', updatedAt: '' }),
      list: jest.fn().mockReturnValue([]),
      get: jest.fn(),
      getCode: jest.fn(),
      invoke: jest.fn().mockReturnValue({ requestId: 'mem', functionId: 'mem-1', status: 'success', result: { ok: true }, duration: 0 }),
      eval: jest.fn().mockReturnValue({ requestId: 'mem', functionId: 'eval-mem', status: 'success', result: { ok: true }, duration: 0 }),
      logs_for: jest.fn().mockReturnValue([]),
      remove: jest.fn().mockReturnValue(true),
    };
    // Empty persistPath disables the ownership registry's on-disk writes (tests
    // never touch the filesystem).
    service = new FunctionsService(baas, store, '');
  });

  /** Every store method: none may be touched by a cluster-mode call. */
  const expectStoreUntouched = () => {
    for (const fn of Object.values(store) as jest.Mock[]) expect(fn).not.toHaveBeenCalled();
  };

  describe('deploy', () => {
    it('deploys AS the customer (their bearer forwarded), pins the code hash, and never touches the store', async () => {
      baas.functionsDeploy.mockResolvedValue({ functionId: 'fn-1', name: 'greet', status: 'active' });
      const info = await service.deploy({ name: 'greet', code: 'function handler(e){ return e; }' }, 'rAlice', 'tok-A');

      expect(info.functionId).toBe('fn-1');
      const [arg, token] = baas.functionsDeploy.mock.calls[0];
      expect(token).toBe('tok-A');
      // The SDK builds the signedCode envelope; the app sends no app-owned flag.
      expect(arg.signedCode).toBeUndefined();
      expect(arg.appOwned).toBeUndefined();
      expect(arg).toMatchObject({ name: 'greet', code: 'function handler(e){ return e; }', runtime: 'nodejs20' });
      expect(info.codeHash).toBe(createHash('sha256').update('function handler(e){ return e; }', 'utf8').digest('hex'));
      expectStoreUntouched();
    });

    it('surfaces a deterministic host rejection (limit reached) with its status, store untouched', async () => {
      baas.functionsDeploy.mockRejectedValue(
        Object.assign(new Error('Function limit reached for app x: maximum 10 functions allowed'), { statusCode: 400 }),
      );
      await expect(service.deploy({ name: 'greet', code: 'x' }, 'rAlice', 'tok-A')).rejects.toMatchObject({ statusCode: 400 });
      expectStoreUntouched();
    });

    it('a cluster outage is an error, never an in-memory deploy', async () => {
      baas.functionsDeploy.mockRejectedValue(new ServiceUnavailableException('functions.deploy: the cluster did not answer'));
      await expect(service.deploy({ name: 'greet', code: 'x' }, 'rAlice', 'tok-A')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expectStoreUntouched();
    });

    it('uses the store directly when unregistered (open mode)', async () => {
      baas.isRegistered.mockReturnValue(false);
      await service.deploy({ name: 'greet', code: 'x' });
      expect(baas.functionsDeploy).not.toHaveBeenCalled();
      expect(store.deploy).toHaveBeenCalled();
    });

    it('attaches the declared paramSchema (kept app-locally, never sent to the host)', async () => {
      const PARAM_SCHEMA = [{ name: 'to', type: 'string' }];
      baas.functionsDeploy.mockResolvedValue({ functionId: 'fn-1', name: 'greet', status: 'active' });
      const info = await service.deploy({ name: 'greet', code: 'x', paramSchema: PARAM_SCHEMA }, 'rAlice', 'tok-A');
      expect(info.paramSchema).toEqual(PARAM_SCHEMA);
      expect(baas.functionsDeploy.mock.calls[0][0].paramSchema).toBeUndefined();
    });
  });

  describe('reads forward the customer bearer and never fall back to the store', () => {
    it('list', async () => {
      baas.functionsList.mockResolvedValue({ functions: [{ functionId: 'fn-1', name: 'a', deployingCustomer: 'xrpl:rAlice' }] });
      const out = await service.listForOwner('rAlice', 'tok-A');
      expect(baas.functionsList).toHaveBeenCalledWith('tok-A');
      expect(out.map((f) => f.functionId)).toEqual(['fn-1']);
      expectStoreUntouched();
    });

    it('list: an outage is an error, not the shared store', async () => {
      baas.functionsList.mockRejectedValue(new ServiceUnavailableException('down'));
      store.list.mockReturnValue([{ functionId: 'someone-elses' }]);
      await expect(service.listForOwner('rAlice', 'tok-A')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(store.list).not.toHaveBeenCalled();
    });

    it('get: forwards the bearer; a host 404 is undefined', async () => {
      baas.functionsGet.mockRejectedValue(new NotFoundException());
      store.get.mockReturnValue({ functionId: 'fn-1' });
      await expect(service.get('fn-1', 'tok-A')).resolves.toBeUndefined();
      expect(baas.functionsGet).toHaveBeenCalledWith('fn-1', 'tok-A');
      expect(store.get).not.toHaveBeenCalled();
    });

    it('invoke: forwards the bearer; a host 404 is undefined; a 429 propagates', async () => {
      baas.functionsInvoke.mockResolvedValue({ requestId: 'r', functionId: 'fn-1', status: 'success', duration: 1 });
      await service.invoke('fn-1', { n: 1 }, 'tok-A');
      expect(baas.functionsInvoke).toHaveBeenCalledWith('fn-1', { n: 1 }, 'tok-A');

      baas.functionsInvoke.mockRejectedValueOnce(new NotFoundException());
      await expect(service.invoke('fn-1', {}, 'tok-A')).resolves.toBeUndefined();

      baas.functionsInvoke.mockRejectedValueOnce(Object.assign(new Error('quota'), { statusCode: 429 }));
      await expect(service.invoke('fn-1', {}, 'tok-A')).rejects.toMatchObject({ statusCode: 429 });
      expectStoreUntouched();
    });

    it('eval: forwards code, input and bearer; a 429 propagates', async () => {
      baas.functionsEval.mockResolvedValue({ requestId: 'r', functionId: 'eval-1', status: 'success', result: { evaluated: true }, duration: 2 });
      const res = await service.eval({ code: 'function handler(e){ return e; }', input: { n: 7 } }, 'tok-A');
      expect(res.status).toBe('success');
      const [body, token] = baas.functionsEval.mock.calls[0];
      expect(body.signedCode).toBeUndefined();
      expect(body.input).toEqual({ n: 7 });
      expect(token).toBe('tok-A');

      baas.functionsEval.mockRejectedValueOnce(Object.assign(new Error('quota'), { statusCode: 429 }));
      await expect(service.eval({ code: 'x' }, 'tok-A')).rejects.toMatchObject({ statusCode: 429 });
      expectStoreUntouched();
    });

    it('eval: open mode answers with the in-memory synthetic eval', async () => {
      baas.isRegistered.mockReturnValue(false);
      const res = await service.eval({ code: 'x' });
      expect(baas.functionsEval).not.toHaveBeenCalled();
      expect(res.status).toBe('success');
    });

    it('logs: forwards the bearer and trusts an empty array', async () => {
      baas.functionsLogs.mockResolvedValue({ logs: [] });
      store.logs_for.mockReturnValue([{ timestamp: 't', level: 'INFO', message: 'stale-in-memory' }]);
      await expect(service.logs('fn-1', undefined, 'tok-A')).resolves.toEqual([]);
      expect(baas.functionsLogs).toHaveBeenCalledWith('fn-1', undefined, 'tok-A');
      expect(store.logs_for).not.toHaveBeenCalled();
    });

    it('logs: a host 404 is [], an outage is an error', async () => {
      baas.functionsLogs.mockRejectedValueOnce(new NotFoundException());
      await expect(service.logs('fn-1', undefined, 'tok-A')).resolves.toEqual([]);
      baas.functionsLogs.mockRejectedValueOnce(new ServiceUnavailableException('down'));
      await expect(service.logs('fn-1', undefined, 'tok-A')).rejects.toBeInstanceOf(ServiceUnavailableException);
      expectStoreUntouched();
    });

    it('code: the host STORED source, read as the customer', async () => {
      baas.functionsGetCode.mockResolvedValue({ functionId: 'fn-c', code: 'HOST_SRC', codeHash: 'abc' });
      await expect(service.code('fn-c', 'tok-A')).resolves.toEqual({ functionId: 'fn-c', code: 'HOST_SRC', codeHash: 'abc' });
      expect(baas.functionsGetCode).toHaveBeenCalledWith('fn-c', 'tok-A');
      expectStoreUntouched();
    });

    it('code: a function the host does not show this customer is code null, no hash', async () => {
      baas.functionsGetCode.mockRejectedValue(new NotFoundException());
      store.getCode.mockReturnValue('LEAKED_SRC');
      await expect(service.code('fn-x', 'tok-A')).resolves.toEqual({ functionId: 'fn-x', code: null });
      expect(store.getCode).not.toHaveBeenCalled();
    });

    it('code: open mode reads the session source + hash from the store', async () => {
      baas.isRegistered.mockReturnValue(false);
      store.getCode.mockReturnValue('SRC');
      store.get.mockReturnValue({ functionId: 'fn-1', name: 'x', runtime: 'nodejs20', status: 'active', triggers: [], resources: {}, codeHash: 'h', createdAt: 't', updatedAt: 't' });
      await expect(service.code('fn-1')).resolves.toEqual({ functionId: 'fn-1', code: 'SRC', codeHash: 'h' });
    });
  });
});

/**
 * Ownership against a faked host that keeps the real host's rules
 * (host-baas-functions.service.ts on develop): a function records its
 * `deployingCustomer` (`xrpl:<address>`, or `'app'` for the app's shared one);
 * a customer sees their own plus the shared ones; replace-by-name is per owner;
 * a customer deletes, pauses and resumes only their own; a paused
 * function's invoke is a 409 for its owner, and only after the owner gate.
 * Every call needs a customer bearer
 * (BaasService.forCustomer is a 401 without one).
 */
describe('FunctionsService — ownership against the host', () => {
  type HostFn = {
    functionId: string;
    name: string;
    deployingCustomer: string;
    code: string;
    runtime: string;
    paused?: boolean;
  };
  const ACTORS: Record<string, string> = { 'tok-A': 'xrpl:rAlice', 'tok-B': 'xrpl:rBob', 'tok-E': 'xrpl:rEve' };
  let host: Map<string, HostFn>;
  let reportOwner: boolean;
  let baas: any;
  let service: FunctionsService;
  let seq = 0;

  const actor = (token?: string): string => {
    if (!token || !ACTORS[token]) throw new UnauthorizedException('customer-session bearer required');
    return ACTORS[token];
  };
  const visible = (f: HostFn | undefined, who: string): f is HostFn =>
    !!f && (f.deployingCustomer === who || f.deployingCustomer === 'app');
  const view = (f: HostFn) => {
    const { code: _code, ...rest } = f;
    return reportOwner ? { ...rest, status: 'active' } : { ...rest, deployingCustomer: undefined, status: 'active' };
  };
  const seedShared = (name: string): string => {
    const functionId = `fn-${++seq}`;
    host.set(functionId, { functionId, name, deployingCustomer: 'app', code: 'SHARED', runtime: 'nodejs20' });
    return functionId;
  };

  const makeService = (registered = true): FunctionsService => {
    host = new Map();
    reportOwner = true;
    baas = {
      isRegistered: jest.fn().mockReturnValue(registered),
      functionsDeploy: jest.fn(async (body: any, token?: string) => {
        const owner = actor(token);
        const same = [...host.values()].find((f) => f.deployingCustomer === owner && f.name === body.name);
        const functionId = same?.functionId ?? `fn-${++seq}`;
        host.set(functionId, { functionId, name: body.name, deployingCustomer: owner, code: body.code, runtime: body.runtime });
        return view(host.get(functionId)!);
      }),
      functionsList: jest.fn(async (token?: string) => {
        const who = actor(token);
        return { functions: [...host.values()].filter((f) => visible(f, who)).map(view) };
      }),
      functionsGet: jest.fn(async (id: string, token?: string) => {
        const f = host.get(id);
        if (!visible(f, actor(token))) throw new NotFoundException();
        return view(f);
      }),
      functionsDelete: jest.fn(async (id: string, token?: string) => {
        const f = host.get(id);
        if (!f || f.deployingCustomer !== actor(token)) throw new NotFoundException();
        host.delete(id);
        return { deleted: true };
      }),
      functionsInvoke: jest.fn(async (id: string, _input: unknown, token?: string) => {
        const f = host.get(id);
        if (!visible(f, actor(token))) throw new NotFoundException();
        // assertNotPaused runs AFTER the owner gate: a non-owner never learns it is paused.
        if (f.paused) throw Object.assign(new Error('Function is paused'), { statusCode: 409 });
        return { requestId: 'r', functionId: id, status: 'success', result: { ok: true }, duration: 1 };
      }),
      // requireEditableFunction: the owner only — a shared function is a 404 for a customer.
      ...Object.fromEntries(
        (['functionsPause', 'functionsResume'] as const).map((name) => [
          name,
          jest.fn(async (id: string, token?: string) => {
            const f = host.get(id);
            if (!f || f.deployingCustomer !== actor(token)) throw new NotFoundException();
            f.paused = name === 'functionsPause';
            return view(f);
          }),
        ]),
      ),
      functionsGetCode: jest.fn(),
      functionsEval: jest.fn(),
      functionsLogs: jest.fn(),
    };
    return new FunctionsService(baas, new FunctionsStoreService(), '');
  };

  beforeEach(() => {
    service = makeService(true);
  });

  describe('deploy', () => {
    it("the host's deployingCustomer is the owner", async () => {
      const fn = await service.deploy({ name: 'mine', code: 'X' }, 'rAlice', 'tok-A');
      expect(host.get(fn.functionId)?.deployingCustomer).toBe('xrpl:rAlice');
      expect(fn.owner).toBe('rAlice');
      expect((await service.get(fn.functionId, 'tok-A'))?.owner).toBe('rAlice');
    });

    it("a same-name deploy by another customer is a different function and leaves the first one's code alone", async () => {
      const a = await service.deploy({ name: 'greet', code: 'ALICE' }, 'rAlice', 'tok-A');
      const b = await service.deploy({ name: 'greet', code: 'BOB' }, 'rBob', 'tok-B');
      expect(b.functionId).not.toBe(a.functionId);
      expect(host.get(a.functionId)?.code).toBe('ALICE');
      expect(host.get(a.functionId)?.deployingCustomer).toBe('xrpl:rAlice');
    });

    it('a deploy with no customer bearer is refused, never made as the app', async () => {
      await expect(service.deploy({ name: 'greet', code: 'X' }, 'rAlice', undefined)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(host.size).toBe(0);
    });
  });

  describe('the local registry never grants what the host refuses', () => {
    it('a registry record naming the caller does not make a shared (app) function theirs', async () => {
      const shared = seedShared('shared');
      // Stale/forged sidecar record: the registry claims rAlice owns it.
      (service as any).ownership.setOwner(shared, 'rAlice');
      const seen = await service.get(shared, 'tok-A');
      expect(seen?.owner).toBeUndefined();
      await expect(service.pause(shared, 'rAlice', 'tok-A')).rejects.toBeInstanceOf(NotFoundException);
      expect(host.get(shared)?.paused).toBeFalsy();
      expect(await service.removeForOwner(shared, 'rAlice', 'tok-A')).toBe(false);
      expect(host.has(shared)).toBe(true);
    });

    it("a registry record naming the caller does not make another customer's function theirs", async () => {
      const bobFn = await service.deploy({ name: 'b', code: 'B' }, 'rBob', 'tok-B');
      (service as any).ownership.setOwner(bobFn.functionId, 'rAlice');
      // The host does not even show it to rAlice.
      expect(await service.get(bobFn.functionId, 'tok-A')).toBeUndefined();
      expect(await service.removeForOwner(bobFn.functionId, 'rAlice', 'tok-A')).toBe(false);
      expect(host.has(bobFn.functionId)).toBe(true);
    });

    it('an owner the app does not know is not a pass: the delete still goes to the host as the customer', async () => {
      reportOwner = false; // an older host that does not report deployingCustomer
      const shared = seedShared('legacy'); // no registry record either
      expect((await service.get(shared, 'tok-A'))?.owner).toBeUndefined();
      expect(await service.removeForOwner(shared, 'rAlice', 'tok-A')).toBe(false);
      expect(baas.functionsDelete).toHaveBeenCalledWith(shared, 'tok-A');
      expect(host.has(shared)).toBe(true);
    });

    it('with no host owner reported, a registry owner that is not the caller still refuses (403)', async () => {
      const aliceFn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      reportOwner = false;
      // Make the function visible to Eve on the host side (shared), so only the
      // registry stands between her and the delete.
      host.get(aliceFn.functionId)!.deployingCustomer = 'app';
      await expect(service.removeForOwner(aliceFn.functionId, 'rEve', 'tok-E')).rejects.toThrow('not your function');
      expect(baas.functionsDelete).not.toHaveBeenCalled();
    });
  });

  describe('listForOwner', () => {
    it("a customer sees their own functions plus the shared ones — never another customer's", async () => {
      const shared = seedShared('shared');
      const aliceFn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      const bobFn = await service.deploy({ name: 'b', code: 'B' }, 'rBob', 'tok-B');

      const aliceView = (await service.listForOwner('rAlice', 'tok-A')).map((f) => f.functionId);
      expect(aliceView.sort()).toEqual([shared, aliceFn.functionId].sort());
      const bobView = (await service.listForOwner('rBob', 'tok-B')).map((f) => f.functionId);
      expect(bobView.sort()).toEqual([shared, bobFn.functionId].sort());
    });

    it('open mode: the whole single-tenant store, with no host call', async () => {
      service = makeService(false);
      const a = await service.deploy({ name: 'a', code: 'A' }, 'rAlice');
      const b = await service.deploy({ name: 'b', code: 'B' }, 'rBob');
      const ids = (await service.listForOwner('rAlice')).map((f) => f.functionId);
      expect(ids).toEqual(expect.arrayContaining([a.functionId, b.functionId]));
      expect(baas.functionsList).not.toHaveBeenCalled();
    });
  });

  describe('removeForOwner', () => {
    it('an owner deletes their own function on the host, as themselves', async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await expect(service.removeForOwner(fn.functionId, 'rAlice', 'tok-A')).resolves.toBe(true);
      expect(baas.functionsDelete).toHaveBeenCalledWith(fn.functionId, 'tok-A');
      expect(host.has(fn.functionId)).toBe(false);
    });

    it("another customer's function is a 404 for the caller and survives", async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await expect(service.removeForOwner(fn.functionId, 'rEve', 'tok-E')).resolves.toBe(false);
      expect(host.has(fn.functionId)).toBe(true);
    });

    it('a shared function is not deletable by a customer', async () => {
      const shared = seedShared('shared');
      await expect(service.removeForOwner(shared, 'rAlice', 'tok-A')).resolves.toBe(false);
      expect(host.has(shared)).toBe(true);
    });

    it('open mode is an ungated delete from the in-memory store', async () => {
      service = makeService(false);
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice');
      await expect(service.removeForOwner(fn.functionId, undefined)).resolves.toBe(true);
      expect(baas.functionsDelete).not.toHaveBeenCalled();
    });
  });

  describe('pause / resume: the HOST flag, set as the caller', () => {
    it('an owner pauses then resumes on the host, as themselves; status reflects it', async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      expect((await service.pause(fn.functionId, 'rAlice', 'tok-A')).status).toBe('paused');
      expect(baas.functionsPause).toHaveBeenCalledWith(fn.functionId, 'tok-A');
      expect(host.get(fn.functionId)?.paused).toBe(true);
      expect((await service.get(fn.functionId, 'tok-A'))?.status).toBe('paused');
      expect((await service.resume(fn.functionId, 'rAlice', 'tok-A')).status).toBe('active');
      expect(baas.functionsResume).toHaveBeenCalledWith(fn.functionId, 'tok-A');
      expect(host.get(fn.functionId)?.paused).toBe(false);
    });

    it("another customer's function is a 404 for a pause, and stays unpaused", async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await expect(service.pause(fn.functionId, 'rEve', 'tok-E')).rejects.toBeInstanceOf(NotFoundException);
      expect(host.get(fn.functionId)?.paused).toBeFalsy();
    });

    it('a shared function cannot be paused by a customer (the host 404)', async () => {
      const shared = seedShared('shared');
      await expect(service.pause(shared, 'rAlice', 'tok-A')).rejects.toBeInstanceOf(NotFoundException);
      expect(host.get(shared)?.paused).toBeFalsy();
    });

    it('pause requires cluster mode and a caller', async () => {
      const open = makeService(false);
      const fn = await open.deploy({ name: 'a', code: 'A' }, 'rAlice');
      await expect(open.pause(fn.functionId, 'rAlice')).rejects.toBeInstanceOf(ForbiddenException);

      const cluster = makeService(true);
      const cfn = await cluster.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await expect(cluster.pause(cfn.functionId, undefined, 'tok-A')).rejects.toBeInstanceOf(ForbiddenException);
      expect(baas.functionsPause).not.toHaveBeenCalled();
    });

    it("a paused function: the owner's invoke reaches the host and gets its 409 until resumed", async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await service.pause(fn.functionId, 'rAlice', 'tok-A');
      await expect(service.invoke(fn.functionId, { n: 1 }, 'tok-A')).rejects.toMatchObject({ statusCode: 409 });
      expect(baas.functionsInvoke).toHaveBeenCalledWith(fn.functionId, { n: 1 }, 'tok-A');
      await service.resume(fn.functionId, 'rAlice', 'tok-A');
      await expect(service.invoke(fn.functionId, { n: 1 }, 'tok-A')).resolves.toMatchObject({ status: 'success' });
    });

    it("another customer's invoke of a paused function is the host's 404 — no 'paused' existence oracle", async () => {
      const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
      await service.pause(fn.functionId, 'rAlice', 'tok-A');
      await expect(service.invoke(fn.functionId, { n: 1 }, 'tok-B')).resolves.toBeUndefined();
      expect(baas.functionsInvoke).toHaveBeenCalledWith(fn.functionId, { n: 1 }, 'tok-B');
    });

    it('a local paused record from an older build neither shows the function paused nor blocks its invoke', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'fn-paused-'));
      try {
        const fn = await service.deploy({ name: 'a', code: 'A' }, 'rAlice', 'tok-A');
        const ownershipFile = join(dir, '.functions-ownership.json');
        writeFileSync(ownershipFile, JSON.stringify({ [fn.functionId]: { owner: 'rAlice', paused: true } }));
        const restarted = new FunctionsService(baas, new FunctionsStoreService(), join(dir, '.agent-templates.json'));
        expect((await restarted.get(fn.functionId, 'tok-A'))?.status).toBe('active');
        await expect(restarted.invoke(fn.functionId, { n: 1 }, 'tok-A')).resolves.toMatchObject({ status: 'success' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('a shared function is invocable by any customer, as that customer', async () => {
      const shared = seedShared('shared');
      await expect(service.invoke(shared, { n: 1 }, 'tok-B')).resolves.toMatchObject({ status: 'success' });
      expect(baas.functionsInvoke).toHaveBeenCalledWith(shared, { n: 1 }, 'tok-B');
    });
  });
});
