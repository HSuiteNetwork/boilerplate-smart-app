import { NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import {
  Rules,
  agentAuthorityRefusals,
  buildDefaultAgentValidatorRules,
} from '@hsuite/smart-engines-sdk';
import { BaasService } from '../baas.service';

/**
 * Unit coverage for the smart-app's storage / messaging / functions bridge.
 *
 * These ride the SDK's typed BaasClient sub-clients. Storage and messaging run
 * on the END-USER's customer-scoped view (`forCustomer(token)` ->
 * `X-Customer-Session-Token`, the host's customer scope),
 * and so does every functions call. The host's
 * deterministic rejections surface verbatim through `SdkHttpError`.
 * `storageDownload` rides the typed `storage.downloadWithMeta` (bytes +
 * content-type) — it's also the probe for the shared `withReauth` retry
 * behavior, now driven through the typed sub-client throwing a 401-shaped error.
 */
describe('BaasService SDK sub-client bridge (smart-app)', () => {
  let service: BaasService;

  beforeEach(() => {
    // ConfigService stub: only SMART_HOST_URL matters.
    const config = {
      get: jest.fn((key: string) => (key === 'SMART_HOST_URL' ? 'http://host.test' : undefined)),
    } as any;
    service = new BaasService(config);

    // Pretend the service is registered against a live cluster: an appId + a
    // cached Face A session token. Each describe injects the client shape it
    // needs (typed sub-clients, or { authenticate } for the reauth probe).
    (service as any).appId = 'app-123';
    (service as any).sessionToken = 'app-session-jwt';
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('storage (customer-scoped StorageClient)', () => {
    let storage: {
      upload: jest.Mock;
      listFiles: jest.Mock;
      delete: jest.Mock;
      downloadWithMeta: jest.Mock;
    };
    /** The app's own (tenant-wide) storage sub-client — a customer request must never reach it. */
    let appStorage: Record<string, jest.Mock>;
    let forCustomer: jest.Mock;

    beforeEach(() => {
      storage = {
        upload: jest.fn(),
        listFiles: jest.fn(),
        delete: jest.fn(),
        downloadWithMeta: jest.fn(),
      };
      appStorage = { upload: jest.fn(), listFiles: jest.fn(), delete: jest.fn(), downloadWithMeta: jest.fn() };
      forCustomer = jest.fn(() => ({ storage }));
      (service as any).client = { storage: appStorage, forCustomer };
    });

    afterEach(() => {
      for (const fn of Object.values(appStorage)) expect(fn).not.toHaveBeenCalled();
    });

    it('downloads via the typed downloadWithMeta (bytes + content-type) on the customer\'s view', async () => {
      storage.downloadWithMeta.mockResolvedValue({
        bytes: new Uint8Array([1, 2, 3]),
        contentType: 'image/png',
      });
      const out = await service.storageDownload('Qm1', 'cust-jwt');

      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(storage.downloadWithMeta).toHaveBeenCalledWith('Qm1');
      expect(out).toEqual({ buffer: Buffer.from([1, 2, 3]), contentType: 'image/png' });
    });

    it('defaults the content-type to octet-stream when the host omits it', async () => {
      storage.downloadWithMeta.mockResolvedValue({ bytes: new Uint8Array([9]) });
      const out = await service.storageDownload('Qm1', 'cust-jwt');
      expect(out).toEqual({
        buffer: Buffer.from([9]),
        contentType: 'application/octet-stream',
      });
    });

    it('throws NotFoundException when the host 404s a download (absent, or not the caller\'s)', async () => {
      storage.downloadWithMeta.mockRejectedValue(
        Object.assign(new Error('not found'), { statusCode: 404 }),
      );
      await expect(service.storageDownload('missing', 'cust-jwt')).rejects.toThrow(/not found on the cluster/);
    });

    it('a download the cluster does not answer is a 503 — there is no fallback to fall to', async () => {
      storage.downloadWithMeta.mockRejectedValue(new Error('cluster unreachable'));
      await expect(service.storageDownload('Qm1', 'cust-jwt')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('uploads on the customer\'s view', async () => {
      storage.upload.mockResolvedValue({ cid: 'Qm1' });
      await service.storageUpload(Buffer.from('hi'), 'a.txt', { mimeType: 'text/plain' }, 'cust-jwt');

      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(storage.upload).toHaveBeenCalledWith(expect.any(Buffer), 'a.txt', { mimeType: 'text/plain' });
    });

    it('lists the customer\'s files (unwrapping { files })', async () => {
      storage.listFiles.mockResolvedValue({ files: [{ fileId: 'f1' }], total: 1 });
      const out = await service.storageList('cust-jwt');

      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(storage.listFiles).toHaveBeenCalledWith();
      expect(out).toEqual([{ fileId: 'f1' }]);
    });

    it('deletes by cid on the customer\'s view', async () => {
      storage.delete.mockResolvedValue({ success: true });
      const out = await service.storageDelete('Qm1', 'cust-jwt');

      expect(storage.delete).toHaveBeenCalledWith('Qm1');
      expect(out).toEqual({ success: true });
    });

    it('a list the cluster does not answer is a 503, never null (null used to mean "serve the shared store")', async () => {
      storage.listFiles.mockRejectedValue(new Error('cluster unreachable'));
      await expect(service.storageList('cust-jwt')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('rethrows a deterministic host rejection verbatim', async () => {
      storage.listFiles.mockRejectedValue(Object.assign(new Error('forbidden'), { statusCode: 403 }));
      await expect(service.storageList('cust-jwt')).rejects.toMatchObject({ statusCode: 403, message: 'forbidden' });
    });

    it('refuses (401) with no customer token rather than run as the app', async () => {
      await expect(service.storageList(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(forCustomer).not.toHaveBeenCalled();
      expect(storage.listFiles).not.toHaveBeenCalled();
    });
  });

  describe('messaging (customer-scoped MessagingClient)', () => {
    let messaging: { publish: jest.Mock; getHistory: jest.Mock };
    let appMessaging: { publish: jest.Mock; getHistory: jest.Mock };
    let forCustomer: jest.Mock;

    beforeEach(() => {
      messaging = { publish: jest.fn(), getHistory: jest.fn() };
      appMessaging = { publish: jest.fn(), getHistory: jest.fn() };
      forCustomer = jest.fn(() => ({ messaging }));
      (service as any).client = { messaging: appMessaging, forCustomer };
    });

    afterEach(() => {
      expect(appMessaging.publish).not.toHaveBeenCalled();
      expect(appMessaging.getHistory).not.toHaveBeenCalled();
    });

    it('publishes the message unwrapped (SDK wraps { data }) on the customer\'s view', async () => {
      messaging.publish.mockResolvedValue({ id: 'm1' });
      await service.publish('room', { payload: 'hello' }, 'cust-jwt');

      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(messaging.publish).toHaveBeenCalledWith('room', { payload: 'hello' });
    });

    it('returns history messages and forwards the limit', async () => {
      messaging.getHistory.mockResolvedValue({ messages: [{ id: 'm1' }], total: 1, hasMore: false });
      const out = await service.messagingHistory('room', 50, 'cust-jwt');

      expect(messaging.getHistory).toHaveBeenCalledWith('room', { limit: 50 });
      expect(out).toEqual([{ id: 'm1' }]);
    });

    it('omits the limit option when none is given', async () => {
      messaging.getHistory.mockResolvedValue({ messages: [], total: 0, hasMore: false });
      await service.messagingHistory('room', undefined, 'cust-jwt');
      expect(messaging.getHistory).toHaveBeenCalledWith('room', undefined);
    });

    it('a history the cluster does not answer is a 503', async () => {
      messaging.getHistory.mockRejectedValue(new Error('cluster unreachable'));
      await expect(service.messagingHistory('room', 50, 'cust-jwt')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('refuses (401) with no customer token rather than run as the app', async () => {
      await expect(service.publish('room', { payload: 'x' }, undefined)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(forCustomer).not.toHaveBeenCalled();
    });
  });

  describe('functions (customer-scoped FunctionsClient)', () => {
    const OPS = ['deploy', 'list', 'get', 'getCode', 'invoke', 'eval', 'getLogs', 'delete', 'pause', 'resume'] as const;
    let functions: Record<(typeof OPS)[number], jest.Mock>;
    /** The app's own (tenant-wide) functions sub-client — a customer route must never reach it. */
    let appFunctions: Record<string, jest.Mock>;
    let forCustomer: jest.Mock;

    beforeEach(() => {
      functions = Object.fromEntries(OPS.map((op) => [op, jest.fn().mockResolvedValue({})])) as never;
      appFunctions = Object.fromEntries(OPS.map((op) => [op, jest.fn()]));
      forCustomer = jest.fn(() => ({ functions }));
      (service as any).client = { functions: appFunctions, forCustomer };
    });

    afterEach(() => {
      for (const fn of Object.values(appFunctions)) expect(fn).not.toHaveBeenCalled();
    });

    /** Mimic SdkHttpError: carries the host's verbatim message + statusCode. */
    const sdkError = (status: number, message?: string): Error =>
      Object.assign(new Error(message ?? `API error: ${status}`), { statusCode: status });

    /** Every public functions method, driven with the customer token. */
    const calls: Array<[string, (token: string | undefined) => Promise<unknown>, (typeof OPS)[number]]> = [
      ['functionsDeploy', (t) => service.functionsDeploy({ name: 'x', code: 'y' }, t), 'deploy'],
      ['functionsList', (t) => service.functionsList(t), 'list'],
      ['functionsGet', (t) => service.functionsGet('fn-1', t), 'get'],
      ['functionsGetCode', (t) => service.functionsGetCode('fn-1', t), 'getCode'],
      ['functionsInvoke', (t) => service.functionsInvoke('fn-1', { n: 7 }, t), 'invoke'],
      ['functionsEval', (t) => service.functionsEval({ code: 'y' }, t), 'eval'],
      ['functionsLogs', (t) => service.functionsLogs('fn-1', undefined, t), 'getLogs'],
      ['functionsDelete', (t) => service.functionsDelete('fn-1', t), 'delete'],
      ['functionsPause', (t) => service.functionsPause('fn-1', t), 'pause'],
      ['functionsResume', (t) => service.functionsResume('fn-1', t), 'resume'],
    ];

    it.each(calls)('%s runs on the customer\'s view', async (_name, call, op) => {
      await call('cust-jwt');
      expect(forCustomer).toHaveBeenCalledWith('cust-jwt');
      expect(functions[op]).toHaveBeenCalledTimes(1);
    });

    it.each(calls)('%s refuses (401) with no customer token rather than run as the app', async (_name, call) => {
      await expect(call(undefined)).rejects.toBeInstanceOf(UnauthorizedException);
      expect(forCustomer).not.toHaveBeenCalled();
    });

    it('deploys with no app-owned flag: the function binds to the customer', async () => {
      await service.functionsDeploy({ name: 'x', code: 'y' }, 'cust-jwt');
      const [req] = functions.deploy.mock.calls[0];
      expect(req).toMatchObject({ name: 'x', code: 'y', codeType: 'inline', runtime: 'nodejs20' });
      expect(req).not.toHaveProperty('appOwned');
    });

    it('rethrows the host message + statusCode when the cluster rejects a deploy (limit reached)', async () => {
      functions.deploy.mockRejectedValue(sdkError(400, 'Function limit reached for app x: maximum 10 functions allowed'));
      await expect(service.functionsDeploy({ name: 'x', code: 'y' }, 'cust-jwt')).rejects.toMatchObject({
        statusCode: 400,
        message: 'Function limit reached for app x: maximum 10 functions allowed',
      });
    });

    it('propagates a 403 verbatim', async () => {
      functions.deploy.mockRejectedValue(sdkError(403, 'forbidden'));
      await expect(service.functionsDeploy({ name: 'x', code: 'y' }, 'cust-jwt')).rejects.toMatchObject({ statusCode: 403 });
    });

    it('a host 404 is a NotFoundException (absent, or not the caller\'s)', async () => {
      functions.get.mockRejectedValue(sdkError(404));
      await expect(service.functionsGet('missing', 'cust-jwt')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('a 5xx is a 503 — never null, so no caller can fall back to the shared store', async () => {
      functions.list.mockRejectedValue(sdkError(503));
      await expect(service.functionsList('cust-jwt')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('not registered is a 503', async () => {
      (service as any).appId = null;
      await expect(service.functionsList('cust-jwt')).rejects.toBeInstanceOf(ServiceUnavailableException);
    });
  });

  describe('resolveCustomerAddress', () => {
    let customerSession: { validate: jest.Mock };
    const sdkError = (status: number, message?: string): Error =>
      Object.assign(new Error(message ?? `API error: ${status}`), { statusCode: status });

    beforeEach(() => {
      customerSession = { validate: jest.fn() };
      (service as any).client = { customerSession };
    });

    it('resolves the customerAddress from a valid bearer', async () => {
      customerSession.validate.mockResolvedValue({ customerAddress: 'rAlice' });
      await expect(service.resolveCustomerAddress('cust.jwt')).resolves.toBe('rAlice');
      expect(customerSession.validate).toHaveBeenCalledWith('cust.jwt');
    });

    it('returns undefined when no bearer is supplied', async () => {
      await expect(service.resolveCustomerAddress(undefined)).resolves.toBeUndefined();
      expect(customerSession.validate).not.toHaveBeenCalled();
    });

    it('swallows a host rejection to undefined', async () => {
      customerSession.validate.mockRejectedValue(sdkError(401, 'invalid token'));
      await expect(service.resolveCustomerAddress('bad.jwt')).resolves.toBeUndefined();
    });

    it('returns undefined when not registered', async () => {
      (service as any).client = null;
      (service as any).appId = null;
      await expect(service.resolveCustomerAddress('cust.jwt')).resolves.toBeUndefined();
    });
  });

  // The canonical rules are built with the REAL SDK builders, so an SDK upgrade
  // that tightens `build()` fails here and not at the first create on a cluster.
  // SDK 10 refuses an agent rule that grants no action
  // type: the 9.x template threw `RuleBuildError` on every agent publish.
  describe('canonical rule publish (real SDK builders)', () => {
    let publish: jest.Mock;

    beforeEach(() => {
      publish = jest.fn(async () => ({
        ruleRef: { chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1.000000001' },
      }));
      (service as any).client = { rules: { publish } };
    });

    it.each(['token', 'account', 'topic', 'agent'] as const)(
      'builds a %s rule the SDK preflight accepts, publishes it once and caches the ruleRef',
      async (type) => {
        const ref = await service.getOrPublishRuleRef(type);
        expect(ref).toEqual({ chain: 'hedera', topicId: '0.0.1', consensusTimestamp: '1.000000001' });
        expect(publish).toHaveBeenCalledTimes(1);
        const rule = publish.mock.calls[0][0];
        expect(rule.type).toBe(type);
        expect(Rules.validate(rule)).toEqual({ valid: true, errors: [] });

        await service.getOrPublishRuleRef(type);
        expect(publish).toHaveBeenCalledTimes(1);
      },
    );

    it('the agent template authorises nothing: transfer only, to the deny-all sentinel only', async () => {
      await service.getOrPublishAgentRuleRef();
      const rule = publish.mock.calls[0][0];

      expect(agentAuthorityRefusals(rule)).toEqual([]);
      expect(rule.actionTypeRestrictions).toEqual({ allowed: ['transfer'] });
      expect(rule.recipientAllowlist).toEqual({ addresses: ['__deny_all__'] });
      expect(rule.defaultSecurity).toBe('full');
      expect(rule.defaultController).toBe('owner');
      // The SDK's own default-deny agent rule carries the same two grants.
      const canonical = buildDefaultAgentValidatorRules();
      expect(rule.actionTypeRestrictions).toEqual(canonical.actionTypeRestrictions);
      expect(rule.recipientAllowlist).toEqual(canonical.recipientAllowlist);
    });
  });

  // Owner-acting entity calls ride the SDK's raw HttpClient so the SDK keeps
  // ownership of auth, base URL, retries, and circuit-breaking. The list / delete
  // forward the customer as the bearer (`onBehalfOf`); every create goes out as
  // the APP, vouching for and sponsoring the customer.
  describe('withReauth (session re-authentication)', () => {
    let authenticate: jest.Mock;
    let downloadWithMeta: jest.Mock;

    beforeEach(() => {
      authenticate = jest.fn().mockResolvedValue({ token: 'fresh-jwt' });
      downloadWithMeta = jest.fn();
      (service as any).client = { authenticate, forCustomer: () => ({ storage: { downloadWithMeta } }) };
      (service as any).signerInfo = {
        chain: 'xrpl',
        address: 'rTEST',
        publicKey: 'EDPUB',
        signPurpose: jest.fn().mockResolvedValue('sig'),
      };
    });

    /** Same shape as the SDK's auth-expiry error so `isAuthError` matches. */
    const unauthorized = (): Error =>
      Object.assign(new Error('Invalid or expired authentication token'), { statusCode: 401 });

    it('re-authenticates once and retries with the refreshed token on a 401', async () => {
      downloadWithMeta
        .mockRejectedValueOnce(unauthorized())
        .mockResolvedValueOnce({ bytes: new Uint8Array([1, 2]), contentType: 'text/plain' });

      const out = await service.storageDownload('Qm1', 'cust-jwt');

      expect(downloadWithMeta).toHaveBeenCalledTimes(2);
      expect(authenticate).toHaveBeenCalledTimes(1);
      expect(out).toEqual({ buffer: expect.any(Buffer), contentType: 'text/plain' });
    });

    it('retries exactly once on a persistent 401, then surfaces the 401 (no loop)', async () => {
      downloadWithMeta.mockRejectedValue(unauthorized());

      await expect(service.storageDownload('Qm1', 'cust-jwt')).rejects.toMatchObject({ statusCode: 401 });

      expect(downloadWithMeta).toHaveBeenCalledTimes(2);
      expect(authenticate).toHaveBeenCalledTimes(1);
    });
  });
});
