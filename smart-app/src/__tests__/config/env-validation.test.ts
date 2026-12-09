import { validateEnvironment } from '../../config/env-validation';

/**
 * env-validation must keep the in-memory boot path working: every required
 * Smart Engines cred is optional, and defaults are chosen so a fresh clone
 * boots.
 */
describe('validateEnvironment', () => {
  const original = { ...process.env };

  afterEach(() => {
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, original);
  });

  function setEnv(env: Record<string, string | undefined>) {
    for (const k of Object.keys(process.env)) delete process.env[k];
    for (const [k, v] of Object.entries(env)) {
      if (v !== undefined) process.env[k] = v;
    }
  }

  it('boots with completely empty env (zero-cred fork-and-run)', () => {
    setEnv({});
    const cfg = validateEnvironment();
    expect(cfg.NODE_ENV).toBe('development');
    expect(cfg.PORT).toBe(3005);
    expect(cfg.APP_ID).toBe('smart-app');
    expect(cfg.XRPL_NETWORK).toBe('testnet');
    expect(cfg.XRPL_ADDRESS).toBeUndefined();
    expect(cfg.XRPL_SEED).toBeUndefined();
    expect(cfg.VALIDATOR_URL).toBeUndefined();
    expect(cfg.SMART_HOST_URL).toBeUndefined();
    // No tier knob: the tier belongs to the paid subscription `hsuite subscribe` creates.
    expect(cfg).not.toHaveProperty('SUBSCRIPTION_TIER');
  });

  it('coerces numeric strings', () => {
    setEnv({ PORT: '4000', REQUEST_TIMEOUT: '60000' });
    const cfg = validateEnvironment();
    expect(cfg.PORT).toBe(4000);
    expect(cfg.REQUEST_TIMEOUT).toBe(60000);
  });

  it('rejects invalid NODE_ENV', () => {
    setEnv({ NODE_ENV: 'staging' });
    expect(() => validateEnvironment()).toThrow(/Environment validation failed/);
  });

  it('rejects production + ALLOW_INSECURE=true', () => {
    setEnv({ NODE_ENV: 'production', ALLOW_INSECURE: 'true' });
    expect(() => validateEnvironment()).toThrow(/ALLOW_INSECURE/);
  });

  it('accepts cluster-mode env shape', () => {
    setEnv({
      NODE_ENV: 'development',
      VALIDATOR_URL: 'https://gateway.testnet.hsuite.network',
      SMART_HOST_URL: 'https://gateway.testnet.hsuite.network',
      XRPL_ADDRESS: 'rWallet',
      XRPL_SEED: 'sSeed',
      XRPL_PUBLIC_KEY: 'ED-pub',
      SUBSCRIPTION_APP_ID: 'app-1',
      APP_ID: 'app-1',
    });
    const cfg = validateEnvironment();
    expect(cfg.XRPL_ADDRESS).toBe('rWallet');
    expect(cfg.VALIDATOR_URL).toBe('https://gateway.testnet.hsuite.network');
    expect(cfg.SUBSCRIPTION_APP_ID).toBe('app-1');
  });

  it('rejects malformed URL', () => {
    setEnv({ VALIDATOR_URL: 'not-a-url' });
    expect(() => validateEnvironment()).toThrow(/Environment validation failed/);
  });

  it('does not surface a SKIP_SUBSCRIPTION_CHECK field (removed)', () => {
    setEnv({ SKIP_SUBSCRIPTION_CHECK: 'true' });
    const cfg = validateEnvironment();
    expect((cfg as unknown as Record<string, unknown>).SKIP_SUBSCRIPTION_CHECK).toBeUndefined();
  });
});
