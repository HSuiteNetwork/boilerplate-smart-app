import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { FunctionsController } from '../functions.controller';

/**
 * Controller coverage: every route hands the caller's bearer to the service, so
 * the host serves it AS that customer, and the source-reveal
 * route 404s when the function is unknown (no source AND no hash fingerprint)
 * rather than returning an empty body.
 */
describe('FunctionsController — GET :id/code', () => {
  let functions: any;
  let controller: FunctionsController;

  beforeEach(() => {
    functions = { code: jest.fn(), deploy: jest.fn(), invoke: jest.fn(), eval: jest.fn() };
    controller = new FunctionsController(functions);
  });

  describe('per-user token forwarding', () => {
    it('invoke unwraps { input } and forwards the customer token', async () => {
      functions.invoke.mockResolvedValue({ result: 1 });
      await controller.invoke('fn-1', { input: { n: 7 } }, 'Bearer cust.jwt');
      expect(functions.invoke).toHaveBeenCalledWith('fn-1', { n: 7 }, 'cust.jwt');
    });

    it('invoke forwards a raw payload (no input key) as-is', async () => {
      functions.invoke.mockResolvedValue({ result: 1 });
      await controller.invoke('fn-1', { n: 7 } as Record<string, unknown>, 'Bearer cust.jwt');
      expect(functions.invoke).toHaveBeenCalledWith('fn-1', { n: 7 }, 'cust.jwt');
    });

    it('eval forwards the body + customer token', async () => {
      functions.eval.mockResolvedValue({ result: 1 });
      await controller.eval({ code: 'x', input: { n: 7 } } as never, 'Bearer cust.jwt');
      expect(functions.eval).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'x', input: { n: 7 } }),
        'cust.jwt',
      );
    });
  });

  // Pins the `extractBearer` contract through the controller surface so the WS4
  // extraction to a shared util can't silently change parsing behavior.
  describe('extractBearer semantics (via invoke forwarding)', () => {
    const tokenForwardedFor = async (authorization?: string): Promise<string | undefined> => {
      functions.invoke.mockResolvedValue({ ok: true });
      await controller.invoke('fn-1', { input: 1 }, authorization);
      return functions.invoke.mock.calls.at(-1)?.[2];
    };

    it('parses Bearer <token>', async () => expect(await tokenForwardedFor('Bearer abc')).toBe('abc'));
    it('is case-insensitive on the scheme', async () =>
      expect(await tokenForwardedFor('bearer abc')).toBe('abc'));
    it('trims surrounding whitespace', async () =>
      expect(await tokenForwardedFor('  Bearer abc  ')).toBe('abc'));
    it('returns undefined for an empty token', async () =>
      expect(await tokenForwardedFor('Bearer ')).toBeUndefined());
    it('returns undefined for a non-Bearer scheme', async () =>
      expect(await tokenForwardedFor('Token abc')).toBeUndefined());
    it('returns undefined when the header is absent', async () =>
      expect(await tokenForwardedFor(undefined)).toBeUndefined());
  });

  describe('POST / (deploy)', () => {
    // The deploy route now takes @Req() first to read request.customer for ownership.
    const noCustomer = {} as never;

    it('maps a cluster 4xx rejection (limit reached) to an HttpException with the host message', async () => {
      functions.deploy.mockRejectedValue(
        Object.assign(new Error('Function limit reached for app x: maximum 10 functions allowed'), {
          statusCode: 400,
        }),
      );
      await expect(controller.deploy(noCustomer, { name: 'x', code: 'y' } as never)).rejects.toMatchObject({
        status: 400,
        message: 'Function limit reached for app x: maximum 10 functions allowed',
      });
    });

    it('returns the deployed function on success', async () => {
      const fn = { functionId: 'fn-1', name: 'x' };
      functions.deploy.mockResolvedValue(fn);
      await expect(controller.deploy(noCustomer, { name: 'x', code: 'y' } as never)).resolves.toBe(fn);
    });

    it('forwards request.customer.customerAddress as the owner and the bearer for the host', async () => {
      functions.deploy.mockResolvedValue({ functionId: 'fn-1', name: 'x' });
      const req = { customer: { customerAddress: 'rAlice' } } as never;
      await controller.deploy(req, { name: 'x', code: 'y' } as never, 'Bearer cust.jwt');
      expect(functions.deploy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'x', code: 'y' }),
        'rAlice',
        'cust.jwt',
      );
    });

    it('passes owner=undefined and no bearer when there is no customer session (open mode)', async () => {
      functions.deploy.mockResolvedValue({ functionId: 'fn-1', name: 'x' });
      await controller.deploy(noCustomer, { name: 'x', code: 'y' } as never);
      expect(functions.deploy).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'x', code: 'y' }),
        undefined,
        undefined,
      );
    });
  });

  describe('owner-scoped list / delete / pause / resume', () => {
    beforeEach(() => {
      functions.listForOwner = jest.fn();
      functions.removeForOwner = jest.fn();
      functions.pause = jest.fn();
      functions.resume = jest.fn();
    });

    it('list forwards the caller address to listForOwner', async () => {
      functions.listForOwner.mockResolvedValue([{ functionId: 'fn-1' }]);
      const req = { customer: { customerAddress: 'rAlice' } } as never;
      const out = await controller.list(req, 'Bearer cust.jwt');
      expect(functions.listForOwner).toHaveBeenCalledWith('rAlice', 'cust.jwt');
      expect(out).toEqual({ functions: [{ functionId: 'fn-1' }] });
    });

    it('list forwards undefined when there is no customer (open mode → full list)', async () => {
      functions.listForOwner.mockResolvedValue([]);
      await controller.list({} as never);
      expect(functions.listForOwner).toHaveBeenCalledWith(undefined, undefined);
    });

    it('delete forwards the caller to removeForOwner', async () => {
      functions.removeForOwner.mockResolvedValue(true);
      const req = { customer: { customerAddress: 'rAlice' } } as never;
      await expect(controller.remove(req, 'fn-1', 'Bearer cust.jwt')).resolves.toEqual({ deleted: true });
      expect(functions.removeForOwner).toHaveBeenCalledWith('fn-1', 'rAlice', 'cust.jwt');
    });

    it('delete 404s when removeForOwner returns false', async () => {
      functions.removeForOwner.mockResolvedValue(false);
      await expect(controller.remove({} as never, 'nope')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('delete lets a ForbiddenException propagate (Nest maps to 403)', async () => {
      functions.removeForOwner.mockRejectedValue(new ForbiddenException('not your function'));
      const req = { customer: { customerAddress: 'rEve' } } as never;
      await expect(controller.remove(req, 'fn-1')).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('pause / resume forward the caller and return the FunctionInfo', async () => {
      const paused = { functionId: 'fn-1', status: 'paused' };
      const active = { functionId: 'fn-1', status: 'active' };
      functions.pause.mockResolvedValue(paused);
      functions.resume.mockResolvedValue(active);
      const req = { customer: { customerAddress: 'rAlice' } } as never;

      await expect(controller.pause(req, 'fn-1', 'Bearer cust.jwt')).resolves.toBe(paused);
      expect(functions.pause).toHaveBeenCalledWith('fn-1', 'rAlice', 'cust.jwt');
      await expect(controller.resume(req, 'fn-1', 'Bearer cust.jwt')).resolves.toBe(active);
      expect(functions.resume).toHaveBeenCalledWith('fn-1', 'rAlice', 'cust.jwt');
    });

    it('get and logs read as the caller (bearer forwarded to both lookups)', async () => {
      functions.get = jest.fn().mockResolvedValue({ functionId: 'fn-1' });
      functions.logs = jest.fn().mockResolvedValue([{ message: 'mine' }]);
      await expect(controller.get('fn-1', 'Bearer cust.jwt')).resolves.toEqual({ functionId: 'fn-1' });
      expect(functions.get).toHaveBeenLastCalledWith('fn-1', 'cust.jwt');
      await expect(controller.logs('fn-1', 'Bearer cust.jwt')).resolves.toEqual({ logs: [{ message: 'mine' }] });
      expect(functions.get).toHaveBeenLastCalledWith('fn-1', 'cust.jwt');
      expect(functions.logs).toHaveBeenCalledWith('fn-1', undefined, 'cust.jwt');
    });

    it('get / logs 404 when the host does not show the function to the caller', async () => {
      functions.get = jest.fn().mockResolvedValue(undefined);
      functions.logs = jest.fn();
      await expect(controller.get('fn-x', 'Bearer cust.jwt')).rejects.toBeInstanceOf(NotFoundException);
      await expect(controller.logs('fn-x', 'Bearer cust.jwt')).rejects.toBeInstanceOf(NotFoundException);
      expect(functions.logs).not.toHaveBeenCalled();
    });
  });

  it('returns the source + codeHash for a session function', async () => {
    functions.code.mockResolvedValue({ functionId: 'fn-1', code: 'SRC', codeHash: 'h' });

    const out = await controller.code('fn-1', 'Bearer cust.jwt');
    expect(out).toEqual({ functionId: 'fn-1', code: 'SRC', codeHash: 'h' });
    expect(functions.code).toHaveBeenCalledWith('fn-1', 'cust.jwt');
  });

  it('returns hash-only (code: null) for a cluster function not deployed this session', async () => {
    functions.code.mockResolvedValue({ functionId: 'fn-x', code: null, codeHash: 'hh' });

    const out = await controller.code('fn-x');
    expect(out.code).toBeNull();
    expect(out.codeHash).toBe('hh');
  });

  it('404s when the function is unknown (no source and no hash)', async () => {
    functions.code.mockResolvedValue({ functionId: 'nope', code: null, codeHash: undefined });

    await expect(controller.code('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});
