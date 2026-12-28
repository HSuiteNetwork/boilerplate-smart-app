import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createXrplWeb3Signer } from '@hsuite/smart-engines-sdk';
import { AppModule } from '../app.module';

/**
 * The whole app, booted holding credentials that did NOT authenticate — the
 * second-round security review finding.
 *
 * Open mode (every route passes, unauthenticated) is the zero-credential
 * sandbox only. An app that holds `VALIDATOR_API_KEY`, or cluster credentials
 * whose boot auth failed (the host blipped), is NOT open: before the fix the
 * owner guard read "not registered" as open mode, so ANY anonymous caller drove
 * the validator-direct routes (wipe, mint, freeze, transfer…) with the app's
 * key. Here such a caller gets a 503 and the validator never sees a request.
 */
const SEED = 'snoPBrXtMeMyMHUVTgbuqAfg1SUTb'; // public test vector (baas.service.test.ts)
const ENV = [
  'SMART_HOST_URL',
  'XRPL_SEED',
  'XRPL_ADDRESS',
  'SUBSCRIPTION_APP_ID',
  'APP_TOKEN',
  'APP_TOKEN_FILE',
  'APP_ID',
  'SMART_APP_ID',
  'VALIDATOR_URL',
  'VALIDATOR_API_KEY',
];

/** A local HTTP server that answers every request with `status` and counts them. */
async function fakeServer(status: number): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'fake' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits };
}

describe.each([
  ['only VALIDATOR_API_KEY is configured', false],
  ['cluster credentials are configured but boot auth failed', true],
])('AppModule boot — %s', (_label, withCluster) => {
  let app: INestApplication;
  let base: string;
  let validator: Awaited<ReturnType<typeof fakeServer>>;
  let host: Awaited<ReturnType<typeof fakeServer>>;
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const k of ENV) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    validator = await fakeServer(200);
    host = await fakeServer(500); // every auth step fails
    process.env.VALIDATOR_URL = validator.url;
    process.env.VALIDATOR_API_KEY = 'test-validator-key';
    if (withCluster) {
      process.env.SMART_HOST_URL = host.url;
      process.env.XRPL_SEED = SEED;
      process.env.XRPL_ADDRESS = createXrplWeb3Signer(SEED).address;
      // Bound to an existing app, so boot authenticates (and the host fails it).
      // Without one, boot refuses to register before any auth call.
      process.env.SUBSCRIPTION_APP_ID = 'app-preset';
    }
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app?.close();
    await new Promise((r) => validator?.server.close(r));
    await new Promise((r) => host?.server.close(r));
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('boot auth really was attempted and failed (the scenario is the one under test)', async () => {
    // In open mode this answers 200 `{ mode: 'memory' }` with no auth.
    expect((await fetch(`${base}/baas/status`)).status).toBe(503);
    if (withCluster) expect(host.hits.some((h) => h.includes('/auth/'))).toBe(true);
  });

  it.each(['wipe', 'mint', 'freeze', 'pause'])(
    'an anonymous POST /api/tokens/xrpl/TOK/%s is a 503 and never reaches the validator',
    async (op) => {
      const res = await fetch(`${base}/api/tokens/xrpl/TOK/${op}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: 'rVictim', amount: '1' }),
      });
      expect(res.status).toBe(503);
      expect(validator.hits).toEqual([]);
    },
  );

  it('an anonymous POST /api/transfers is a 503 and never reaches the validator', async () => {
    const res = await fetch(`${base}/api/transfers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chain: 'xrpl', from: 'rApp', to: 'rAttacker', amount: '1' }),
    });
    expect(res.status).toBe(503);
    expect(validator.hits).toEqual([]);
  });

  it('the in-memory BaaS planes are not served as an open sandbox (503)', async () => {
    const res = await fetch(`${base}/baas/db/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'x' }),
    });
    expect(res.status).toBe(503);
  });

  it('public routes are still served', async () => {
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });
});
