import { Logger } from '@nestjs/common';
import { BaasClient, createXrplWeb3Signer } from '@hsuite/smart-engines-sdk';
import { BaasService } from '../../services/baas.service';
import { BaasAuthService } from '../../services/baas-auth.service';

/**
 * Open mode is decided by CONFIGURATION — the app holds no credential — never
 * by whether boot auth happened to succeed (second-round
 * security review). An app whose credentials did not authenticate keeps retrying
 * the cluster instead of quietly becoming the open sandbox.
 */
const SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb'; // public test vector (baas.service.test.ts)
const ADDRESS = createXrplWeb3Signer(SEED).address;

function config(values: Record<string, string>) {
  return { get: jest.fn((k: string, d?: unknown) => values[k] ?? d) } as any;
}

describe('BaasService.isOpenMode — decided by configuration', () => {
  const savedToken = process.env.APP_TOKEN;
  const savedTokenFile = process.env.APP_TOKEN_FILE;
  const savedHost = process.env.SMART_HOST_URL;
  afterEach(() => {
    if (savedTokenFile === undefined) delete process.env.APP_TOKEN_FILE;
    else process.env.APP_TOKEN_FILE = savedTokenFile;
    if (savedToken === undefined) delete process.env.APP_TOKEN;
    else process.env.APP_TOKEN = savedToken;
    if (savedHost === undefined) delete process.env.SMART_HOST_URL;
    else process.env.SMART_HOST_URL = savedHost;
  });
  beforeEach(() => {
    delete process.env.APP_TOKEN;
    delete process.env.APP_TOKEN_FILE;
    delete process.env.SMART_HOST_URL;
  });

  it('no credential at all: open', () => {
    expect(new BaasService(config({})).isOpenMode()).toBe(true);
  });

  it('a seed with no host to authenticate against is still open (nothing can act with it)', () => {
    expect(new BaasService(config({ XRPL_SEED: SEED, XRPL_ADDRESS: ADDRESS })).isOpenMode()).toBe(true);
  });

  it.each<[string, Record<string, string>]>([
    ['VALIDATOR_API_KEY only', { VALIDATOR_API_KEY: 'k' }],
    ['host + seed + address (web3 challenge)', { SMART_HOST_URL: 'http://h', XRPL_SEED: SEED, XRPL_ADDRESS: ADDRESS }],
  ])('%s, not authenticated: NOT open', (_l, values) => {
    const svc = new BaasService(config(values));
    expect(svc.isRegistered()).toBe(false);
    expect(svc.isOpenMode()).toBe(false);
  });

  it('APP_TOKEN + SMART_HOST_URL (deployment context), not authenticated: NOT open', () => {
    process.env.APP_TOKEN = 't';
    process.env.SMART_HOST_URL = 'http://h';
    expect(new BaasService(config({})).isOpenMode()).toBe(false);
  });

  it('APP_TOKEN_FILE + SMART_HOST_URL (the token is only a file), not authenticated: NOT open', () => {
    process.env.APP_TOKEN_FILE = '/var/run/secrets/hsuite/app-token/APP_TOKEN';
    process.env.SMART_HOST_URL = 'http://h';
    expect(new BaasService(config({})).isOpenMode()).toBe(false);
  });

  it('APP_TOKEN + SMART_HOST_URL with no APP_ID: not registered, not open, and says why (no silent 503)', async () => {
    process.env.APP_TOKEN = 't';
    process.env.SMART_HOST_URL = 'http://smart-host.ns.svc';
    const savedIds = [process.env.APP_ID, process.env.SUBSCRIPTION_APP_ID];
    delete process.env.APP_ID;
    delete process.env.SUBSCRIPTION_APP_ID;
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const svc = new BaasService(config({}));
      await svc.onModuleInit();
      expect(svc.isRegistered()).toBe(false);
      expect(svc.isOpenMode()).toBe(false);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('Set APP_ID'));
    } finally {
      error.mockRestore();
      if (savedIds[0] !== undefined) process.env.APP_ID = savedIds[0];
      if (savedIds[1] !== undefined) process.env.SUBSCRIPTION_APP_ID = savedIds[1];
    }
  });

  it('registered: not open', () => {
    const svc = new BaasService(config({}));
    (svc as any).appId = 'app';
    (svc as any).client = {};
    expect(svc.isOpenMode()).toBe(false);
  });
});

describe('BaasAuthService — a failed boot auth is retried, never left as open mode', () => {
  let authenticate: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    delete process.env.APP_TOKEN;
    authenticate = jest.spyOn(BaasClient.prototype, 'authenticate');
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function service() {
    return new BaasService(
      config({ SMART_HOST_URL: 'http://h', XRPL_SEED: SEED, XRPL_ADDRESS: ADDRESS, SUBSCRIPTION_APP_ID: 'app-1' }),
    );
  }

  it('reconnects after the backoff and becomes registered once the host answers', async () => {
    authenticate.mockRejectedValueOnce(new Error('host down')).mockResolvedValue({ token: 'jwt' } as any);
    const svc = service();
    await svc.onModuleInit();
    expect(svc.isRegistered()).toBe(false);
    expect(svc.isOpenMode()).toBe(false);

    await jest.advanceTimersByTimeAsync(BaasAuthService.RECONNECT_BASE_MS);
    expect(authenticate).toHaveBeenCalledTimes(2);
    expect(svc.isRegistered()).toBe(true);
    svc.onApplicationShutdown();
  });

  it('backs off: the delay doubles from the base and is capped', () => {
    expect(BaasAuthService.reconnectDelayMs(1)).toBe(BaasAuthService.RECONNECT_BASE_MS);
    expect(BaasAuthService.reconnectDelayMs(2)).toBe(2 * BaasAuthService.RECONNECT_BASE_MS);
    expect(BaasAuthService.reconnectDelayMs(100)).toBe(BaasAuthService.RECONNECT_MAX_MS);
  });

  it('shutdown cancels the pending reconnect', async () => {
    authenticate.mockRejectedValue(new Error('host down'));
    const svc = service();
    await svc.onModuleInit();
    svc.onApplicationShutdown();
    await jest.advanceTimersByTimeAsync(BaasAuthService.RECONNECT_MAX_MS * 4);
    expect(authenticate).toHaveBeenCalledTimes(1);
  });
});
