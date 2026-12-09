/**
 * BaaS Functions — headless e2e (live testnet, via backend).
 *
 * Mints a customer session, then POSTs `{ code, runtime, input }` to the backend
 * `/functions/eval` (the dapp's "Run once" path; the backend Ed25519-signs the
 * code and forwards to the cluster) and asserts the invocation result.
 *
 * Run:  npm run test:e2e   (needs the backend on :3005 + network to testnet)
 */
import { connect, backendPost, type E2EContext } from './_harness';

type Invocation = { status?: string; result?: unknown; error?: string; logs?: string[]; message?: string };

describe('BaaS Functions — headless e2e (live testnet, via backend)', () => {
  let ctx: E2EContext;
  jest.setTimeout(120_000);

  beforeAll(async () => {
    ctx = await connect();
    expect(ctx.customerToken).toBeTruthy();
  });

  const evalFn = (code: string, input: Record<string, unknown>) =>
    backendPost<Invocation>(ctx, '/functions/eval', { code, runtime: 'nodejs20', input });

  const messages = (b: Invocation) => [b.error, b.message, ...(b.logs || [])].filter(Boolean).join(' | ');

  it('runs an ES-module default export (the placeholder shape) → sum', async () => {
    const { body } = await evalFn('export default async (input) => input.a + input.b;', { a: 2, b: 3 });
    expect(body.status).toBe('success');
    expect(body.result).toBe(5);
  });

  it('runs a handler(input) style function → product', async () => {
    const { body } = await evalFn('function handler(input){ return input.a * input.b; }', { a: 4, b: 5 });
    expect(body.status).toBe('success');
    expect(body.result).toBe(20);
  });

  it('surfaces the REAL validation error (never "[object Object]") for blocked APIs', async () => {
    const { body } = await evalFn('export default () => eval("1+1");', {});
    const msg = messages(body);
    expect(msg).toBeTruthy();
    expect(msg).not.toContain('[object Object]');
    expect(msg.toLowerCase()).toContain('eval');
  });
});
