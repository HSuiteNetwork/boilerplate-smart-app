/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: MIT
 */

/**
 * The dapp signs its customer in against the HOST directly, through the SDK's
 * light `@hsuite/smart-engines-sdk/customer-session` client: challenge → the
 * wallet signs → verify, scoped to the appId and host the backend reports in
 * `/api/health`. The backend's old `/api/customer-session/*` relay is gone, and
 * the browser keeps only the bearer.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector, signal } from '@angular/core';
import { WALLET_PORT, type PortAccount } from '@hsuite/native-connect-wallet-adapters';
import { environment } from '../../environments/environment';
import { SmartAppAuthService } from './smart-app-auth.service';

const account = { address: 'rAlice', ledgerId: 'xrpl', networkId: 'xrpl:testnet' } as PortAccount;
const base = environment.smartAppUrl;
const HOST = 'https://host.example';
const challengeUrl = `${HOST}/api/v3/baas/customer-session/challenge`;
const verifyUrl = `${HOST}/api/v3/baas/customer-session/verify`;

type Answer = { status: number; body: unknown };

/** `answers[url]` is one answer, or a queue consumed call by call (the last one repeats). */
function setup(answers: Record<string, Answer | Answer[]>, signed: Record<string, unknown> = {}) {
  let n = 0;
  const signMessage = vi.fn(async () => ({ signature: `sig-${++n}`, publicKey: 'pk', algorithm: 'ed25519', ...signed }));
  const port = { version: 1, accounts: signal([account]), suggestedAccount: signal(account), signMessage };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const entry = answers[url];
    const answer = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const { status, body } = answer ?? { status: 404, body: { message: `no route ${url}` } };
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const injector = Injector.create({ providers: [{ provide: WALLET_PORT, useValue: port }, SmartAppAuthService] });
  return { auth: injector.get(SmartAppAuthService), fetchMock, signMessage };
}

const registered = (hostUrl = HOST): Answer => ({
  status: 200,
  body: { baas: { registered: true, appId: 'app-1', hostUrl } },
});
const token: Answer = {
  status: 200,
  body: { token: 'tok-1', sessionId: 's', validatorId: 'v', expiresAt: 'e', sessionSecret: 'secret' },
};
const sent = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: url as string,
    method: (init as RequestInit | undefined)?.method ?? 'GET',
    body: (init as RequestInit | undefined)?.body ? JSON.parse((init as RequestInit).body as string) : undefined,
  }));

describe('SmartAppAuthService', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('signs in against the host with the SDK, scoped to the backend-reported appId, and attaches the bearer', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
      [verifyUrl]: token,
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });

    expect(sent(fetchMock)).toEqual([
      { url: `${base}/api/health`, method: 'GET', body: undefined },
      { url: challengeUrl, method: 'POST', body: { appId: 'app-1', chain: 'xrpl', address: 'rAlice' } },
      {
        url: verifyUrl,
        method: 'POST',
        body: { appId: 'app-1', chain: 'xrpl', address: 'rAlice', publicKey: 'pk', signature: 'sig-1', challenge: 'ch-1' },
      },
    ]);
    expect(signMessage).toHaveBeenCalledWith({ account, message: 'ch-1', encoding: 'utf-8' });
    // No leg goes through the smart-app backend any more.
    expect(sent(fetchMock).filter((c) => c.url.includes('/api/customer-session'))).toEqual([]);

    // Cached: the next request reuses the bearer without signing again.
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("forwards the wallet's caipChainId on verify", async () => {
    const { auth, fetchMock } = setup(
      {
        [`${base}/api/health`]: registered(),
        [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
        [verifyUrl]: token,
      },
      { caipChainId: 'xrpl:testnet' },
    );

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(sent(fetchMock).find((c) => c.url === verifyUrl)?.body).toMatchObject({ caipChainId: 'xrpl:testnet' });
  });

  it('open mode (not registered) needs no session: no headers, no sign-in', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: { status: 200, body: { baas: { registered: false, appId: null, hostUrl: null } } },
    });

    expect(await auth.headers()).toEqual({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it('a refused verify (401 bad signature) is not retried and leaves no session, so the next request signs in again', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
      [verifyUrl]: { status: 401, body: { message: 'Invalid signature' } },
    });

    expect(await auth.headers()).toEqual({});
    expect(signMessage).toHaveBeenCalledTimes(1);
    expect(await auth.headers()).toEqual({});
    expect(sent(fetchMock).filter((c) => c.url === verifyUrl)).toHaveLength(2);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('refused by the host (401)'));
  });

  it("a cross-cluster challenge miss is re-requested once, with a fresh signature", async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: [
        { status: 200, body: { challenge: 'ch-1' } },
        { status: 200, body: { challenge: 'ch-2' } },
      ],
      [verifyUrl]: [{ status: 401, body: { message: 'Invalid challenge' } }, token],
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(signMessage).toHaveBeenCalledTimes(2);
    expect(sent(fetchMock).filter((c) => c.url === verifyUrl).map((c) => [c.body.challenge, c.body.signature])).toEqual([
      ['ch-1', 'sig-1'],
      ['ch-2', 'sig-2'],
    ]);
  });

  it('a plain-http host that is not local is refused before anything is sent to it', async () => {
    const { auth, fetchMock, signMessage } = setup({ [`${base}/api/health`]: registered('http://host.example') });

    expect(await auth.headers()).toEqual({});
    expect(sent(fetchMock).map((c) => c.url)).toEqual([`${base}/api/health`]);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it('a plain-http localhost host (the local dev stack) is allowed', async () => {
    const local = 'http://localhost:3010';
    const { auth } = setup({
      [`${base}/api/health`]: registered(local),
      [`${local}/api/v3/baas/customer-session/challenge`]: { status: 200, body: { challenge: 'ch-1' } },
      [`${local}/api/v3/baas/customer-session/verify`]: token,
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
  });
});
