/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * HSTWEBDD-6 wiring: with the app's session providers, a wallet disconnect or
 * an account switch revokes the customer bearer on the host the backend
 * reported in `/api/health`, through the SDK's CustomerSessionClient. The
 * session's own semantics are covered in `@hsuite/native-connect-angular` and
 * `@hsuite/native-connect-widget-shell`.
 */

import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CustomerSessionCoordinator, CustomerSessionService, LoggerService } from '@hsuite/native-connect-angular';
import { WALLET_PORT, type PortAccount, type WalletPort } from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore } from '@hsuite/native-connect-widget-shell';
import { environment } from '../../environments/environment';
import { StubLoggerService, StubWalletPort } from '../testing/connect-angular-stubs';
import { provideSmartAppCustomerSession } from './customer-session.providers';

const HOST = 'https://host.example';
const CHALLENGE_URL = `${HOST}/api/v3/baas/customer-session/challenge`;
const VERIFY_URL = `${HOST}/api/v3/baas/customer-session/verify`;
const END_URL = `${HOST}/api/v3/baas/customer-session/end`;
const STORAGE_KEY = 'hsuite.customerSession';
const ALICE: PortAccount = { address: 'rAlice', ledgerId: 'xrpl', networkId: 'xrpl:testnet' };
const BOB: PortAccount = { address: 'rBob', ledgerId: 'xrpl', networkId: 'xrpl:testnet' };

const inTenMinutes = () => new Date(Date.now() + 600_000).toISOString();

function storeSessionFor(account: PortAccount, token: string): void {
  sessionStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      token,
      sessionId: `session-${token}`,
      expiresAt: inTenMinutes(),
      chain: account.ledgerId,
      address: account.address,
    }),
  );
}

/** Runs effects, then lets pending promises and fetch answers settle. */
async function settle(): Promise<void> {
  TestBed.tick();
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
}

/** Settles until `done` holds, for at most 100 rounds. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) await settle();
}

/** The fake network: the backend's health and the host's customer-session routes. */
function answer(input: RequestInfo | URL): Response {
  const url = String(input);
  if (url === `${environment.smartAppUrl}/api/health`) {
    return Response.json({ baas: { registered: true, appId: 'app-1', hostUrl: HOST } });
  }
  if (url === CHALLENGE_URL) return Response.json({ challenge: 'challenge-1' });
  if (url === VERIFY_URL)
    return Response.json({ token: 'tok-bob', sessionId: 'session-bob', expiresAt: inTenMinutes() });
  if (url === END_URL) return Response.json({ revoked: true });
  return Response.json({ message: `no route ${url}` }, { status: 404 });
}

describe('customer session wiring (HSTWEBDD-6)', () => {
  let port: StubWalletPort;
  let fetchSpy: jasmine.Spy<typeof fetch>;

  beforeEach(() => {
    sessionStorage.clear();
    port = new StubWalletPort();
    port.accountsSignal.set([ALICE]);
    fetchSpy = spyOn(window, 'fetch').and.callFake(async (input: RequestInfo | URL) => answer(input));
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: LoggerService, useClass: StubLoggerService },
        { provide: WALLET_PORT, useValue: port },
        {
          provide: AccountSelectionStore,
          useFactory: (p: WalletPort) => new AccountSelectionStore(p),
          deps: [WALLET_PORT],
        },
        ...provideSmartAppCustomerSession(),
      ],
    });
  });

  afterEach(() => sessionStorage.clear());

  /** The Authorization header of every revocation sent to the host. */
  function revocations(): string[] {
    return fetchSpy.calls
      .allArgs()
      .filter(([url]) => String(url) === END_URL)
      .map(([, init]) => new Headers(init?.headers).get('Authorization') ?? '');
  }

  it('a wallet disconnect revokes the bearer on the reported host', async () => {
    storeSessionFor(ALICE, 'tok-alice');
    TestBed.inject(CustomerSessionCoordinator);
    await settle();
    expect(TestBed.inject(CustomerSessionService).getBearer()).toBe('tok-alice');

    port.accountsSignal.set([]);
    await until(() => revocations().length > 0);

    expect(revocations()).toEqual(['Bearer tok-alice']);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("an account switch revokes the previous account's bearer and signs the new one in", async () => {
    storeSessionFor(ALICE, 'tok-alice');
    TestBed.inject(CustomerSessionCoordinator);
    await settle();
    const session = TestBed.inject(CustomerSessionService);

    port.accountsSignal.set([BOB]);
    await until(() => session.getBearer() === 'tok-bob');

    expect(revocations()).toEqual(['Bearer tok-alice']);
    expect(session.currentSession()?.address).toBe('rBob');
  });
});
