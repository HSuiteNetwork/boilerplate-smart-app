/**
 * Shared TestBed stubs for `@hsuite/native-connect-angular` services.
 *
 * The real services pull in the wallet provider chain (HSuite Native, P2P,
 * WalletConnect v2…) which need browser globals + websockets at boot. In a
 * Karma jsdom-free headless run that's both expensive and noisy, so every
 * spec swaps them out with these lightweight, signal-backed fakes.
 *
 * Each stub mirrors only the slice this app actually consumes:
 *   - `WalletContextService.context()` returns a mutable signal so a test
 *     can flip `isConnected`/`activeAccount` between assertions.
 *   - `TransactionService.signMessage / signAndSubmit` are jasmine spies.
 *   - `HederaTransactionBuilderService.build*` return marker payload objects.
 *   - `LoggerService.scoped` is a no-op.
 *
 * Import `connectAngularTestProviders()` from a spec's `providers` to wire
 * them in one call.
 */
import { Provider, computed, signal } from '@angular/core';
import { provideSmartAppCustomerSession } from '../providers/customer-session.providers';
import {
  HederaTransactionBuilderService,
  LoggerService,
  TransactionService,
  UnifiedWalletService,
  WalletContextService,
  XrplTransactionBuilderService,
} from '@hsuite/native-connect-angular';
import {
  WALLET_PORT,
  WALLET_PORT_VERSION,
  type PortAccount,
  type WalletPort,
} from '@hsuite/native-connect-wallet-adapters';
import { AccountSelectionStore } from '@hsuite/native-connect-widget-shell';

export type StubWalletAccount = {
  address: string;
  ledgerId: string;
  publicKey?: string;
};

export type StubWalletContext = {
  isConnected: boolean;
  activeAccount: StubWalletAccount | null;
  allAccounts: StubWalletAccount[];
  sessions: unknown[];
};

const DEFAULT_CONTEXT: StubWalletContext = {
  isConnected: false,
  activeAccount: null,
  allAccounts: [],
  sessions: [],
};

export class StubWalletContextService {
  readonly contextSignal = signal<StubWalletContext>({ ...DEFAULT_CONTEXT });
  readonly context = this.contextSignal.asReadonly();
  /**
   * Optional linked WALLET_PORT stub (Phase 4): pages now READ the active
   * account through the port/store, so flipping the SDK context must flip
   * the port's granted set too — `connectAngularTestProviders()` wires the
   * link so existing `setConnected(...)` calls keep driving both seams.
   */
  linkedPort?: StubWalletPort;
  setConnected(account: StubWalletAccount): void {
    this.contextSignal.set({
      isConnected: true,
      activeAccount: account,
      allAccounts: [account],
      sessions: [],
    });
    this.linkedPort?.accountsSignal.set([
      {
        ledgerId: account.ledgerId,
        networkId: 'testnet',
        address: account.address,
        ...(account.publicKey ? { publicKey: account.publicKey } : {}),
      },
    ]);
  }
  setDisconnected(): void {
    this.contextSignal.set({ ...DEFAULT_CONTEXT });
    this.linkedPort?.accountsSignal.set([]);
  }
}

/** Spies on the wallet-side signing surface used by SmartAppService. */
export class StubTransactionService {
  signMessage = jasmine
    .createSpy('signMessage')
    .and.resolveTo({ signature: 'sig:test', signedPayload: 'sig:test' });
  signAndSubmit = jasmine
    .createSpy('signAndSubmit')
    .and.resolveTo({ status: 'SUCCESS', txId: 'tx:test', transactionId: 'tx:test' });
  // The Operate withdraw path submits validator-prepared bytes (full mode).
  submitTransaction = jasmine
    .createSpy('submitTransaction')
    .and.resolveTo({ status: 'SUCCESS', transactionId: 'tx:submitted' });
  // Partial-mode co-sign flow: sign locally without submitting.
  signTransaction = jasmine
    .createSpy('signTransaction')
    .and.resolveTo({ signedPayload: 'sig:local-signed', signature: 'sig:local-signed' });
}

/** Marker-returning stubs — only need referential identity for assertions. */
export class StubHederaTransactionBuilderService {
  buildAccountCreate = jasmine.createSpy('buildAccountCreate').and.callFake(
    (_addr: string, _bal: number) => Promise.resolve({ kind: 'AccountCreate' }),
  );
  buildTokenCreate = jasmine.createSpy('buildTokenCreate').and.resolveTo({ kind: 'TokenCreate' });
  buildTokenMint = jasmine.createSpy('buildTokenMint').and.resolveTo({ kind: 'TokenMint' });
  buildTokenBurn = jasmine.createSpy('buildTokenBurn').and.resolveTo({ kind: 'TokenBurn' });
  buildSendHbar = jasmine.createSpy('buildSendHbar').and.resolveTo({ kind: 'SendHbar' });
  buildSendToken = jasmine.createSpy('buildSendToken').and.resolveTo({ kind: 'SendToken' });
  buildAssociateToken = jasmine
    .createSpy('buildAssociateToken')
    .and.resolveTo({ kind: 'AssociateToken' });
}

/** Marker-returning XRPL builder stub — buildPayment returns a base64 marker. */
export class StubXrplTransactionBuilderService {
  buildPayment = jasmine
    .createSpy('buildPayment')
    .and.resolveTo('base64:xrpl-payment');
}

export class StubLoggerService {
  scoped(_scope: string): {
    info: (...a: unknown[]) => void;
    debug: (...a: unknown[]) => void;
    warn: (...a: unknown[]) => void;
    error: (...a: unknown[]) => void;
  } {
    return {
      info: () => {},
      debug: () => {},
      warn: () => {},
      error: () => {},
    };
  }
  info(): void {}
  debug(): void {}
  warn(): void {}
  error(): void {}
}

export class StubUnifiedWalletService {
  allAccounts(): StubWalletAccount[] {
    return [];
  }
}

/** Default granted account the port stub exposes (WALLET_PORT migration). */
export const STUB_PORT_ACCOUNT: PortAccount = {
  ledgerId: 'xrpl',
  networkId: 'testnet',
  address: 'rStubPortAccount',
  publicKey: 'stub-port-pk',
};

/**
 * WalletPort test double (WALLET_PORT migration). Jasmine-spy
 * `submit`/`submitBatch`/`signMessage`; signal-backed `accounts` so a test
 * can flip the granted set (`port.accountsSignal.set([...])` — the
 * AccountSelectionStore recomputes reactively). Defaults to EMPTY
 * (= disconnected), mirroring `DEFAULT_CONTEXT`: since Phase 4 the pages
 * READ the active account through the port, so a granted default would make
 * "no wallet connected" tests see a connected wallet. Connect via the linked
 * `StubWalletContextService.setConnected(...)` (drives both seams) or
 * `port.accountsSignal.set([STUB_PORT_ACCOUNT])`.
 */
export class StubWalletPort implements WalletPort {
  readonly version = WALLET_PORT_VERSION;
  readonly accountsSignal = signal<PortAccount[]>([]);
  readonly accounts = this.accountsSignal.asReadonly();
  readonly suggestedAccount = computed(() => this.accountsSignal()[0] ?? null);
  getCapabilities(): ReturnType<WalletPort['getCapabilities']> {
    return {
      signTransactions: true,
      signMessages: true,
      // v2: mirrors the standalone adapter (this app's host is standalone).
      signOnly: true,
      batch: { hedera: true, xrpl: false },
      ledgers: ['hedera', 'xrpl'],
    };
  }
  noAccountMessage(): string {
    return 'No account';
  }
  submit = jasmine.createSpy('submit').and.resolveTo({ txHash: 'tx:port-test' });
  submitBatch = jasmine.createSpy('submitBatch').and.resolveTo({ txHash: 'batch:port-test' });
  signMessage = jasmine
    .createSpy('signMessage')
    .and.resolveTo({ signature: 'sig:port', publicKey: 'pk:port', algorithm: 'ed25519' });
  // v2 sign-WITHOUT-submit (co-sign flows).
  sign = jasmine.createSpy('sign').and.resolveTo({ signedPayload: 'sig:port-signed' });
}

export function connectAngularTestProviders(): Provider[] {
  // One port + one context stub per TestBed, LINKED (Phase 4): pages read the
  // active account through the port/store, so `setConnected(...)` must drive
  // both the SDK context signal AND the port's granted set.
  const port = new StubWalletPort();
  const walletContext = new StubWalletContextService();
  walletContext.linkedPort = port;
  return [
    { provide: WalletContextService, useValue: walletContext },
    { provide: TransactionService, useClass: StubTransactionService },
    { provide: HederaTransactionBuilderService, useClass: StubHederaTransactionBuilderService },
    { provide: XrplTransactionBuilderService, useClass: StubXrplTransactionBuilderService },
    { provide: LoggerService, useClass: StubLoggerService },
    { provide: UnifiedWalletService, useClass: StubUnifiedWalletService },
    // WALLET_PORT seam (migration Phase 2/4): pages inject
    // WalletPortSubmitService/WalletAccountService (→ WALLET_PORT +
    // AccountSelectionStore), so every TestBed that builds a page needs these
    // resolvable. Mirrors the app's root wiring.
    { provide: WALLET_PORT, useValue: port },
    {
      provide: AccountSelectionStore,
      useFactory: (p: WalletPort) => new AccountSelectionStore(p),
      deps: [WALLET_PORT],
    },
    // The customer session the app registers at root: TabsPage injects its
    // coordinator and renders its sign-out banner.
    ...provideSmartAppCustomerSession(),
  ];
}
