/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * The dapp signs its customer in against the HOST directly: challenge → the
 * wallet signs over WALLET_PORT → verify, scoped to the appId and host the
 * backend reports in `/api/health`. The session is
 * `@hsuite/native-connect-angular`'s `CustomerSessionService`, bound to the
 * wallet by widget-shell's `provideWidgetCustomerSession`; the browser keeps
 * only the bearer, and a sign-out revokes it on that host (HSTWEBDD-6).
 * The disconnect → revoke wiring needs effects, so it is pinned in
 * `customer-session.providers.spec.ts` (Karma).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector, computed, signal } from '@angular/core';
import { LoggerService } from '@hsuite/native-connect-angular';
import { WALLET_PORT, type PortAccount } from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore } from '@hsuite/native-connect-widget-shell';
import { environment } from '../../environments/environment';
import { SmartAppTargetService, provideSmartAppCustomerSession } from './customer-session.providers';
import { SmartAppAuthService } from './smart-app-auth.service';

const XRPL: PortAccount = {
  address: 'rAlice',
  ledgerId: 'xrpl',
  networkId: 'xrpl:testnet',
};
const HEDERA: PortAccount = {
  address: '0.0.1001',
  ledgerId: 'hedera',
  networkId: 'hedera:testnet',
};
const base = environment.smartAppUrl;
const HOST = 'https://host.example';
const challengeUrl = `${HOST}/api/v3/baas/customer-session/challenge`;
const verifyUrl = `${HOST}/api/v3/baas/customer-session/verify`;
const endUrl = `${HOST}/api/v3/baas/customer-session/end`;

type Answer = { status: number; body: unknown };

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    key: () => null,
    get length() {
      return data.size;
    },
  };
}

/** `answers[url]` is one answer, or a queue consumed call by call (the last one repeats). */
function setup(
  answers: Record<string, Answer | Answer[]>,
  options: { signed?: Record<string, unknown>; accounts?: PortAccount[] } = {},
) {
  let n = 0;
  const signMessage = vi.fn(async () => ({
    signature: `sig-${++n}`,
    publicKey: 'pk',
    algorithm: 'ed25519',
    ...options.signed,
  }));
  const accounts = signal<PortAccount[]>(options.accounts ?? [XRPL]);
  const port = {
    accounts,
    suggestedAccount: computed(() => accounts()[0] ?? null),
    signMessage,
  };
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    const entry = answers[url];
    const answer = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const { status, body } = answer ?? {
      status: 404,
      body: { message: `no route ${url}` },
    };
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const noop = () => undefined;
  const injector = Injector.create({
    providers: [
      // Root-provided in the app; a bare injector has no root scope.
      {
        provide: LoggerService,
        useValue: {
          scoped: () => ({ info: noop, warn: noop, error: noop, debug: noop }),
        },
      },
      { provide: WALLET_PORT, useValue: port },
      {
        provide: AccountSelectionStore,
        useFactory: () => new AccountSelectionStore(port),
      },
      ...provideSmartAppCustomerSession(),
      SmartAppTargetService,
      SmartAppAuthService,
    ],
  });
  return { auth: injector.get(SmartAppAuthService), fetchMock, signMessage };
}

const registered = (hostUrl = HOST): Answer => ({
  status: 200,
  body: { baas: { registered: true, appId: 'app-1', hostUrl } },
});
const expiresAt = () => new Date(Date.now() + 15 * 60_000).toISOString();
const token = (id = 'tok-1'): Answer => ({
  status: 200,
  body: {
    token: id,
    sessionId: 's',
    validatorId: 'v',
    expiresAt: expiresAt(),
    sessionSecret: 'secret',
  },
});
const sent = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.map(([url, init]) => {
    const request = init as RequestInit | undefined;
    return {
      url: url as string,
      method: request?.method ?? 'GET',
      body: request?.body ? JSON.parse(request.body as string) : undefined,
      authorization: new Headers(request?.headers).get('Authorization') ?? undefined,
    };
  });

describe('SmartAppAuthService', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('signs in against the host, scoped to the backend-reported appId, and attaches the bearer', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
      [verifyUrl]: token(),
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });

    expect(sent(fetchMock).map(({ url, method, body }) => ({ url, method, body }))).toEqual([
      { url: `${base}/api/health`, method: 'GET', body: undefined },
      {
        url: challengeUrl,
        method: 'POST',
        body: { appId: 'app-1', chain: 'xrpl', address: 'rAlice' },
      },
      {
        url: verifyUrl,
        method: 'POST',
        body: {
          appId: 'app-1',
          chain: 'xrpl',
          address: 'rAlice',
          publicKey: 'pk',
          signature: 'sig-1',
          challenge: 'ch-1',
          caipChainId: 'xrpl:testnet',
        },
      },
    ]);
    expect(signMessage).toHaveBeenCalledWith({
      account: XRPL,
      message: 'ch-1',
      encoding: 'utf-8',
    });
    // No leg goes through the smart-app backend.
    expect(sent(fetchMock).filter((c) => c.url.includes('/api/customer-session'))).toEqual([]);

    // Kept: the next request reuses the bearer without signing again.
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(signMessage).toHaveBeenCalledTimes(1);
  });

  it("sends the wallet's caipChainId when the wallet reports one", async () => {
    const { auth, fetchMock } = setup(
      {
        [`${base}/api/health`]: registered(),
        [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
        [verifyUrl]: token(),
      },
      { signed: { caipChainId: 'xrpl:1' } },
    );

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(sent(fetchMock).find((c) => c.url === verifyUrl)?.body).toMatchObject({ caipChainId: 'xrpl:1' });
  });

  it('signs in with the account the app shows', async () => {
    const { auth, fetchMock } = setup(
      {
        [`${base}/api/health`]: registered(),
        [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
        [verifyUrl]: token(),
      },
      { accounts: [HEDERA, XRPL] },
    );

    await auth.headers();
    expect(sent(fetchMock).find((c) => c.url === challengeUrl)?.body).toMatchObject({
      chain: 'hedera',
      address: '0.0.1001',
    });
  });

  it('open mode (not registered) needs no session: no headers, no sign-in', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: {
        status: 200,
        body: { baas: { registered: false, appId: null, hostUrl: null } },
      },
    });

    expect(await auth.headers()).toEqual({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it('open mode is asked again: once the backend registers, the next request signs in', async () => {
    const { auth, signMessage } = setup({
      [`${base}/api/health`]: [
        { status: 200, body: { baas: { registered: false, appId: null, hostUrl: null } } },
        registered(),
      ],
      [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
      [verifyUrl]: token(),
    });

    expect(await auth.headers()).toEqual({});
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(signMessage).toHaveBeenCalledTimes(1);
  });

  it('no wallet account yet: no headers, no prompt, nothing logged', async () => {
    const { auth, fetchMock, signMessage } = setup({ [`${base}/api/health`]: registered() }, { accounts: [] });

    expect(await auth.headers()).toEqual({});
    expect(sent(fetchMock).map((c) => c.url)).toEqual([`${base}/api/health`]);
    expect(signMessage).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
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

  it('a cross-cluster challenge miss is re-requested once, with a fresh signature', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: [
        { status: 200, body: { challenge: 'ch-1' } },
        { status: 200, body: { challenge: 'ch-2' } },
      ],
      [verifyUrl]: [{ status: 401, body: { message: 'Invalid challenge' } }, token()],
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
    expect(signMessage).toHaveBeenCalledTimes(2);
    expect(
      sent(fetchMock)
        .filter((c) => c.url === verifyUrl)
        .map((c) => [c.body.challenge, c.body.signature]),
    ).toEqual([
      ['ch-1', 'sig-1'],
      ['ch-2', 'sig-2'],
    ]);
  });

  it('a plain-http host that is not local is refused before anything is sent to it', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered('http://host.example'),
    });

    expect(await auth.headers()).toEqual({});
    expect(sent(fetchMock).map((c) => c.url)).toEqual([`${base}/api/health`]);
    expect(signMessage).not.toHaveBeenCalled();
  });

  it('a plain-http localhost host (the local dev stack) is allowed', async () => {
    const local = 'http://localhost:3010';
    const { auth } = setup({
      [`${base}/api/health`]: registered(local),
      [`${local}/api/v3/baas/customer-session/challenge`]: {
        status: 200,
        body: { challenge: 'ch-1' },
      },
      [`${local}/api/v3/baas/customer-session/verify`]: token(),
    });

    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });
  });

  it('signOut revokes the bearer on the host that minted it, and the next request signs in again (HSTWEBDD-6)', async () => {
    const { auth, fetchMock, signMessage } = setup({
      [`${base}/api/health`]: registered(),
      [challengeUrl]: { status: 200, body: { challenge: 'ch-1' } },
      [verifyUrl]: [token('tok-1'), token('tok-2')],
      [endUrl]: { status: 200, body: { revoked: true } },
    });
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-1' });

    await auth.signOut();

    expect(sent(fetchMock).filter((c) => c.url === endUrl)).toEqual([
      expect.objectContaining({
        method: 'POST',
        authorization: 'Bearer tok-1',
      }),
    ]);
    expect(await auth.headers()).toEqual({ Authorization: 'Bearer tok-2' });
    expect(signMessage).toHaveBeenCalledTimes(2);
  });
});
