import { ConfigService } from '@nestjs/config';
import { BaasService } from '../../services/baas.service';

// Intercept `new BaasClient({...})` to assert construction options include
// `pathPrefix: ''`.
const mockAuthenticate = jest.fn().mockResolvedValue({ ok: true });
const mockDeploymentInit = jest.fn().mockResolvedValue({ appId: 'app-from-deploy-init' });
const mockSetAppId = jest.fn();

const baasClientCtorSpy = jest.fn();

jest.mock('@hsuite/smart-engines-sdk', () => {
  const BaasClientMock = jest.fn().mockImplementation((cfg: unknown) => {
    baasClientCtorSpy(cfg);
    return {
      authenticate: mockAuthenticate,
      setAppId: mockSetAppId,
      deployment: { init: mockDeploymentInit },
      // sub-clients for completeness
      db: {},
      storage: {},
      messaging: {},
      agents: {},
      customerSession: {},
    };
  });
  // `BaasClient.fromEnv(process.env, …)` is the STATIC in-cluster deployment-context
  // seam (APP_TOKEN): connect() tries it first and, when it returns a client, takes
  // the pre-authenticated cluster path and short-circuits BEFORE `new BaasClient`,
  // `authenticate`, `setAppId`, and `deployment.init`. These unit tests drive config
  // through a mocked ConfigService (never process.env) with NO deployment context,
  // so fromEnv returns null — that's what lets connect() fall through to the local
  // web3-challenge path every case below asserts on. (Defined inline, not via an
  // outer const, because the factory is hoisted and would hit that const's TDZ.)
  (BaasClientMock as unknown as { fromEnv: jest.Mock }).fromEnv = jest.fn().mockReturnValue(null);
  return {
    BaasClient: BaasClientMock,
    // `createXrplWeb3Signer(seed)` is the SDK's canonical seed→signer factory.
    // BaasService delegates all signer wiring to it; the mock returns a fixed
    // tuple shaped like the real `Web3Signer` so the auth call can proceed.
    createXrplWeb3Signer: jest.fn().mockReturnValue({
      chain: 'xrpl',
      address: 'rWallet',
      publicKey: 'ED-FAKE-PUBKEY',
      signPurpose: jest.fn().mockReturnValue('FAKE_SIG'),
      wallet: { classicAddress: 'rWallet', publicKey: 'ED-FAKE-PUBKEY' },
    }),
  };
});

// A real, validly-encoded XRPL family seed. `detectSigner()` now derives a
// payer XRPL `Wallet.fromSeed(seed)` (for the funded entity-create flow) using
// the REAL `xrpl` lib — which is NOT mocked here — so a placeholder like
// 'sSeed' throws `invalid_input_size`. This is the canonical XRPL test seed
// (the "masterpassphrase" account); any valid seed works since the derived
// wallet address is never asserted on.
const VALID_XRPL_SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb';

function makeConfig(env: Record<string, unknown>): ConfigService {
  return {
    get: (key: string, defaultValue?: unknown) => (env[key] ?? defaultValue),
  } as unknown as ConfigService;
}

describe('BaasService.onModuleInit', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('in-memory mode: stays disabled with no SMART_HOST_URL', async () => {
    const svc = new BaasService(makeConfig({}));
    await svc.onModuleInit();
    expect(svc.isRegistered()).toBe(false);
    expect(svc.getBaasClient()).toBeNull();
    expect(svc.getAppId()).toBeNull();
    expect(baasClientCtorSpy).not.toHaveBeenCalled();
  });

  it('in-memory mode: stays disabled with SMART_HOST_URL but no XRPL creds', async () => {
    const svc = new BaasService(makeConfig({ SMART_HOST_URL: 'https://host.example' }));
    await svc.onModuleInit();
    expect(svc.isRegistered()).toBe(false);
    expect(svc.getBaasClient()).toBeNull();
    expect(baasClientCtorSpy).not.toHaveBeenCalled();
  });

  it('cluster mode (no preset appId): refuses to register — the host never allocates a smart-app', async () => {
    const svc = new BaasService(
      makeConfig({
        SMART_HOST_URL: 'https://host.example',
        XRPL_ADDRESS: 'rWallet',
        XRPL_SEED: VALID_XRPL_SEED,
      }),
    );
    await svc.onModuleInit();

    // `deployment.init` binds an EXISTING app (the host 400s it without appId),
    // so with no SUBSCRIPTION_APP_ID there is nothing to authenticate for.
    expect(baasClientCtorSpy).not.toHaveBeenCalled();
    expect(mockAuthenticate).not.toHaveBeenCalled();
    expect(mockDeploymentInit).not.toHaveBeenCalled();
    expect(svc.isRegistered()).toBe(false);
    expect(svc.getAppId()).toBeNull();
    // Holding chain credentials, it is unregistered, not open mode.
    expect(svc.isOpenMode()).toBe(false);
  });

  it('cluster mode (preset SUBSCRIPTION_APP_ID): binds to preset and does NOT call deployment.init', async () => {
    const svc = new BaasService(
      makeConfig({
        SMART_HOST_URL: 'https://host.example',
        XRPL_ADDRESS: 'rWallet',
        XRPL_SEED: VALID_XRPL_SEED,
        SUBSCRIPTION_APP_ID: 'app-preset',
      }),
    );
    await svc.onModuleInit();

    expect(baasClientCtorSpy).toHaveBeenCalledTimes(1);
    const ctorCfg = baasClientCtorSpy.mock.calls[0][0] as Record<string, unknown>;
    expect(ctorCfg.appId).toBe('app-preset');
    // pathPrefix is unconditionally '' now — the chart routes /api/* straight to
    // the host pod, so the old '/host' prefix was dropped (it produced nginx
    // 404s). Same value as the no-preset case above.
    expect(ctorCfg.pathPrefix).toBe('');
    expect(mockAuthenticate).toHaveBeenCalledTimes(1);
    expect(mockDeploymentInit).not.toHaveBeenCalled();
    expect(mockSetAppId).toHaveBeenCalledWith('app-preset');
    expect(svc.isRegistered()).toBe(true);
    expect(svc.getAppId()).toBe('app-preset');
  });

  it('cluster mode: on authenticate() failure, resets to disabled', async () => {
    mockAuthenticate.mockRejectedValueOnce(new Error('host unreachable'));
    const svc = new BaasService(
      makeConfig({
        SMART_HOST_URL: 'https://host.example',
        XRPL_ADDRESS: 'rWallet',
        XRPL_SEED: VALID_XRPL_SEED,
      }),
    );
    await svc.onModuleInit();
    expect(svc.isRegistered()).toBe(false);
    expect(svc.getBaasClient()).toBeNull();
  });
});
