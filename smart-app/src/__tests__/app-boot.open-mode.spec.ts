import { INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { SdkRequestContextInterceptor, SmartEngineModule } from '@hsuite/smart-engines-sdk/nestjs';
import { AppModule } from '../app.module';
import { CustomerSessionGuard } from '../auth/customer-session.guard';

/**
 * The whole app, booted with zero credentials: the documented fork-and-run
 * open mode must keep working on the SDK this repo pins.
 *
 * Why this exists: since SDK 7, importing the SDK's `SmartEngineModule`
 * registers the SDK's own `CustomerSessionGuard` as a global guard. That guard
 * has no open mode and reads a different `@Public()` key from this app's, so
 * pulling the module in answers 401 on every route — health included — before
 * this app's dual-mode guard is ever consulted.
 */
describe('AppModule boot — zero-credential open mode', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let base: string;
  const saved: Record<string, string | undefined> = {};
  // Every credential, VALIDATOR_API_KEY included: it alone makes the app NOT open.
  const CLUSTER_ENV = [
    'SMART_HOST_URL',
    'XRPL_SEED',
    'XRPL_ADDRESS',
    'SUBSCRIPTION_APP_ID',
    'APP_TOKEN',
    'APP_TOKEN_FILE',
    'APP_ID',
    'SMART_APP_ID',
    'VALIDATOR_API_KEY',
  ];

  beforeAll(async () => {
    for (const k of CLUSTER_ENV) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    for (const k of CLUSTER_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('GET /api/health answers 200', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('ok');
  });

  it('GET /baas/status reports memory mode', async () => {
    const res = await fetch(`${base}/baas/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mode: 'memory', appId: null });
  });

  it('the db plane round-trips against the in-memory store with no auth', async () => {
    const created = await fetch(`${base}/baas/db/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'hello' }),
    });
    expect(created.status).toBe(201);
    const { id, clusterMode } = (await created.json()) as { id: string; clusterMode: string };
    expect(clusterMode).toBe('fallback');
    const read = await fetch(`${base}/baas/db/notes/${id}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { data: unknown }).data).toEqual({ title: 'hello' });
  });

  // SDK 10: `SdkRequestContextInterceptor` puts
  // the customer the guard validated into the async request context, so a BaaS
  // call made while serving them is forwarded AS them and a platform-paid write
  // relayed for them is refused. This app registers it globally next to its own
  // dual-mode CustomerSessionGuard — and still never imports `SmartEngineModule`,
  // whose global SDK guard has no open mode (see the describe doc).
  it('the module graph registers SdkRequestContextInterceptor and CustomerSessionGuard, not SmartEngineModule', () => {
    const modules = [...moduleRef.get(ModulesContainer).values()];
    expect(modules.length).toBeGreaterThan(5);
    expect(modules.map((m) => m.metatype)).not.toContain(SmartEngineModule);
    const classes = modules.flatMap((m) =>
      [...m.providers.values(), ...m.injectables.values()].map((w) => w.metatype),
    );
    expect(classes).toContain(CustomerSessionGuard);
    expect(classes).toContain(SdkRequestContextInterceptor);
  });

  // Open mode with the interceptor live: the guard stamps no customer, the
  // interceptor passes straight through, and the local stores still serve.
  it('functions deploy → list round-trips against the in-memory store with no auth', async () => {
    const deployed = await fetch(`${base}/functions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'open-mode-fn', code: 'module.exports = async () => ({ ok: true })' }),
    });
    expect(deployed.status).toBe(201);
    const { functionId } = (await deployed.json()) as { functionId: string };
    const { functions } = (await (await fetch(`${base}/functions`)).json()) as {
      functions: Array<{ functionId: string }>;
    };
    expect(functions.map((f) => f.functionId)).toContain(functionId);
  });

  it('GET /rules/templates publishes the gallery into the in-memory store', async () => {
    const res = await fetch(`${base}/rules/templates`);
    expect(res.status).toBe(200);
    const { templates } = (await res.json()) as { templates: Array<{ ruleRef: { consensusTimestamp: string } }> };
    expect(templates.length).toBeGreaterThan(0);
    expect(templates.every((t) => t.ruleRef.consensusTimestamp)).toBe(true);
  });

  it('POST /rules/simulate gives no local verdict', async () => {
    const res = await fetch(`${base}/rules/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'token.wipe', rule: { version: '3.0', type: 'agent' } }),
    });
    expect(res.status).toBe(503);
  });

  // The only multer consumer is `FileInterceptor('file')` on storage/upload, and
  // multer is pinned by an override (package.json overridesComment). These drive
  // the real multipart parser through the real app, so a bump that breaks it fails
  // here rather than in a fork.
  describe('POST /baas/storage/upload (multer)', () => {
    const part = () => new Blob(['hello multer'], { type: 'text/plain' });

    it('stores a single file', async () => {
      const form = new FormData();
      form.append('file', part(), 'hello.txt');
      const res = await fetch(`${base}/baas/storage/upload`, { method: 'POST', body: form });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { size: number; filename: string };
      expect(body).toMatchObject({ size: 12, filename: 'hello.txt' });
    });

    // multer 2.5.0 renamed this error's message ('Unexpected field' →
    // 'Unexpected file field'); @nestjs/platform-express 10 maps multer errors
    // to 4xx by message text, so without the filter's MulterError branch this
    // malformed upload became a retryable 500.
    it('answers 400, not 500, for a second file part', async () => {
      const form = new FormData();
      form.append('file', part(), 'a.txt');
      form.append('file', part(), 'b.txt');
      const res = await fetch(`${base}/baas/storage/upload`, { method: 'POST', body: form });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { data: { context: { code: string }; isRetryable: boolean } };
      expect(body.data.context.code).toBe('LIMIT_UNEXPECTED_FILE');
      expect(body.data.isRetryable).toBe(false);
    });
  });
});
