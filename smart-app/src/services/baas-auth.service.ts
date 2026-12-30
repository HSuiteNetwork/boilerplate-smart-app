import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BaasClient,
  createXrplWeb3Signer,
  type Web3Signer,
} from '@hsuite/smart-engines-sdk';
import type { EnvConfig } from '../config/env-validation';
import { hexKeyXrplSigner } from './xrpl-hex-signer';

/**
 * Mutable session/auth state shared between {@link BaasAuthService} and the
 * {@link BaasService} facade.
 *
 * The two existing BaasService specs construct `new BaasService(config)` and
 * poke `client` / `appId` / `sessionToken` / `signerInfo` directly on the
 * BaasService instance, then drive `onModuleInit()` / `storageDownload()` and
 * assert on the resulting state. To keep that contract byte-stable while the
 * auth primitives move here, BaasService remains the single OWNER of this state
 * and BaasAuthService operates on it through this shared accessor — so a poke on
 * the facade and a read inside `withReauth` see the same fields.
 */
export interface BaasAuthState {
  client: BaasClient | null;
  appId: string | null;
  signerInfo: Web3Signer | null;
  sessionToken: string | null;
}

/**
 * BaaS auth/session service — owns the reusable Face A lifecycle primitives:
 * client bootstrap, web3 challenge-response authentication, transparent session
 * re-auth on expiry, and the `withReauth` retry wrapper.
 *
 * BaasService keeps its full public API and remains the owner of the live
 * session state; it delegates these primitives here and forwards its state via
 * {@link bind}.
 */
@Injectable()
export class BaasAuthService {
  /** Delay before the first reconnect after a failed boot auth; it doubles on each failure. */
  static readonly RECONNECT_BASE_MS = 15_000;
  /** Cap on the reconnect delay: a long outage is retried every 5 minutes, never given up on. */
  static readonly RECONNECT_MAX_MS = 300_000;

  private readonly logger = new Logger(BaasAuthService.name);
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  /** Set on shutdown: a connect still in flight then schedules no retry. */
  private stopped = false;
  /**
   * Back-reference to the facade's mutable session state. BaasService is the
   * owner; this service reads/writes through it so the specs' direct field
   * pokes on the facade and the reads here stay consistent. Set via {@link bind}
   * before any primitive is used.
   */
  private state: BaasAuthState | null = null;

  constructor(private readonly configService: ConfigService<EnvConfig>) {}

  /** Attach the facade's shared session state. Called once by BaasService. */
  bind(state: BaasAuthState): void {
    this.state = state;
  }

  private get s(): BaasAuthState {
    if (!this.state) {
      throw new Error('BaasAuthService used before bind() — no session state attached');
    }
    return this.state;
  }

  /**
   * True when the CONFIGURATION asks for cluster mode — exactly the two ways
   * {@link connect} authenticates: the platform's deployment context
   * (`APP_TOKEN_FILE` or `APP_TOKEN`, + `SMART_HOST_URL`, `BaasClient.fromEnv`'s own test) or the
   * local web3 challenge (`SMART_HOST_URL` + `XRPL_SEED` + `XRPL_ADDRESS`).
   * Decided from configuration, never from whether that authentication
   * happened to succeed.
   */
  clusterCredentialsConfigured(): boolean {
    const appToken = process.env.APP_TOKEN_FILE?.trim() || process.env.APP_TOKEN?.trim();
    if (appToken && process.env.SMART_HOST_URL?.trim()) return true;
    return Boolean(
      this.configService.get<string>('SMART_HOST_URL') &&
        this.configService.get<string>('XRPL_SEED') &&
        this.configService.get<string>('XRPL_ADDRESS'),
    );
  }

  /**
   * True when the app holds any credential a caller could act with: cluster
   * credentials, or the `VALIDATOR_API_KEY` that `SmartEngineService` sends on
   * the validator-direct routes. Only an app holding none is the open sandbox.
   */
  holdsAppCredential(): boolean {
    return this.clusterCredentialsConfigured() || Boolean(this.configService.get<string>('VALIDATOR_API_KEY'));
  }

  /** Stop reconnecting: clears a pending retry, and a connect in flight schedules none. */
  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  /** The delay before reconnect `attempt + 1`: doubling from the base, capped. */
  static reconnectDelayMs(attempt: number): number {
    const { RECONNECT_BASE_MS: base, RECONNECT_MAX_MS: max } = BaasAuthService;
    return Math.min(base * 2 ** Math.min(attempt - 1, 16), max);
  }

  /**
   * Schedule the next {@link connect} after a failed one (unref'd, cancelled by
   * {@link stop}). Until it succeeds the app is NOT the open sandbox — it holds
   * credentials — so the guards answer 503 on every non-public route.
   */
  private scheduleReconnect(reason: string): void {
    if (this.stopped) return;
    this.reconnectAttempt += 1;
    const delay = BaasAuthService.reconnectDelayMs(this.reconnectAttempt);
    this.logger.error(
      `BaaS init failed: ${reason} — this app holds cluster credentials, so it is NOT open mode: every ` +
        `non-public route answers 503 until it authenticates. Retry ${this.reconnectAttempt} in ${delay / 1000}s.`,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  /**
   * Build a Web3 signer from the smart-app's XRPL credentials.
   *
   * The SDK's `createXrplWeb3Signer(seed)` is the single source of truth for
   * the `(chain, address, publicKey, signPurpose)` tuple consumed by every
   * authentication flow in the platform (`BaasClient.authenticate`,
   * `SmartEngineClient.connectToCluster`, `ValidatorAuthClient.authenticate
   * WithSigner`). Re-deriving the wallet, building the preimage, and calling
   * `ripple-keypairs.sign` inline — as a previous revision of this file did
   * — duplicates SDK internals and risks drifting from the validator's
   * verifier semantics.
   *
   * If the env doesn't carry XRPL credentials, return `null` and the caller
   * falls back to the zero-cred in-memory boot path documented in the README.
   */
  detectSigner(): Web3Signer | null {
    const seed = this.configService.get<string>('XRPL_SEED');
    const address = this.configService.get<string>('XRPL_ADDRESS');
    if (!seed || !address) return null;
    // Base58 family seed (`s...`) → the SDK factory. Raw hex private key
    // (`00…`/`ED…`, what the HSuite wallet exports) → the hex signer, same
    // Web3Signer shape and signing (see xrpl-hex-signer.ts).
    const signer = seed.startsWith('s')
      ? createXrplWeb3Signer(seed)
      : hexKeyXrplSigner(seed);
    // Sanity-check the env-provided address against what the seed actually
    // derives — a mismatch means the .env was edited by hand and will fail
    // verification on the host side. Catching it here gives a clearer error.
    if (signer.address !== address) {
      this.logger.warn(
        `XRPL_ADDRESS (${address}) does not match the address derived from ` +
          `XRPL_SEED (${signer.address}). Using the derived address; fix the ` +
          `.env to silence this warning.`,
      );
    }
    return signer;
  }

  /**
   * Bootstrap + authenticate the Face A session (smart-app → cluster).
   *
   * Mirrors the original `BaasService.onModuleInit` body verbatim, operating on
   * the shared {@link BaasAuthState}: detect the signer, construct the
   * `BaasClient`, run the three-step web3 challenge-response, then bind to the
   * preset `SUBSCRIPTION_APP_ID` (no preset: a configuration error). On any
   * failure it resets `client`/`appId` to null and retries with a capped
   * backoff ({@link scheduleReconnect}) — a retry is what an operator restart
   * would do. Never the in-memory fallback: an app with credentials whose
   * authentication failed is unregistered, not open (see `BaasService.isOpenMode`).
   */
  async connect(): Promise<void> {
    // ── In-cluster deployment context (trustless APP_TOKEN) ──────────────────
    // When the platform DEPLOYS this app, `smart-deployer` injects the
    // deployment context via the cluster-env Secret: the INTERNAL SMART_HOST_URL
    // and a TSS-minted APP_TOKEN (a pre-authorized app session the smart-host's
    // AppTokenGuard accepts). `BaasClient.fromEnv` returns a client that is
    // already authenticated against the in-cluster host — no XRPL challenge, no
    // developer-managed URL (the internal host doesn't even serve the challenge
    // route; that's the local-dev path). Returns null when the context is absent
    // (i.e. running locally), so we fall through to the web3-challenge path.
    // This one seam is what lets identical code reach cluster mode BOTH locally
    // and deployed.
    const deployed = BaasClient.fromEnv(process.env, { timeout: 180000 });
    if (deployed) {
      this.s.client = deployed;
      this.s.appId = deployed.getAppId() ?? null;
      this.s.sessionToken = process.env.APP_TOKEN ?? null;
      // XRPL_SEED is still forwarded, so keep a signer for owner-signed chain
      // ops — but cluster mode does NOT depend on it here (the APP_TOKEN does).
      this.s.signerInfo = this.detectSigner();
      if (!this.s.appId) {
        // smart-deployer always injects APP_ID next to APP_TOKEN; without one
        // the app is not registered and, holding an APP_TOKEN, not open mode
        // either. A configuration error, not an outage: no retry would fix it.
        this.logger.error(
          'BaaS auth: APP_TOKEN + SMART_HOST_URL are set but neither APP_ID nor SUBSCRIPTION_APP_ID is — ' +
            'the app cannot bind to its smart-app, so every non-public route answers 503. Set APP_ID.',
        );
        return;
      }
      this.logger.log(
        `BaaS auth: in-cluster deployment context (APP_TOKEN), host ` +
          `${deployed.getHostUrl()}, appId ${this.s.appId} — cluster mode`,
      );
      return;
    }

    const hostUrl = this.configService.get('SMART_HOST_URL');
    if (!hostUrl) {
      const partial = ['APP_TOKEN', 'XRPL_SEED', 'XRPL_ADDRESS'].filter((k) => this.configService.get<string>(k as never));
      this.logger.warn(
        'SMART_HOST_URL not set, BaaS features disabled' +
          (partial.length ? ` — ${partial.join(', ')} ignored without it` : ''),
      );
      return;
    }

    const signerInfo = this.detectSigner();
    this.s.signerInfo = signerInfo;
    if (!signerInfo) {
      this.logger.warn(
        'BaaS auth skipped (no real chain credentials). Run `hsuite init` then ' +
          '`hsuite subscribe` to bootstrap; until then /baas/* endpoints use the ' +
          'in-memory BaasStoreService.',
      );
      return;
    }

    // The host never allocates a smart-app: `deployment.init` issues push
    // credentials for an EXISTING one and 400s a body without `appId`. So
    // without `SUBSCRIPTION_APP_ID` (minted by `hsuite subscribe`) this app
    // cannot register. A configuration error, not an outage: no retry fixes it.
    const presetAppId = this.configService.get<string>('SUBSCRIPTION_APP_ID');
    if (!presetAppId) {
      this.logger.error(
        'BaaS auth: SMART_HOST_URL and XRPL credentials are set but SUBSCRIPTION_APP_ID is not — the host ' +
          'never allocates a smart-app, so this one cannot register and every non-public route answers 503. ' +
          'Run `hsuite subscribe` and set SUBSCRIPTION_APP_ID.',
      );
      return;
    }

    try {
      const client = new BaasClient({
        hostUrl,
        appId: presetAppId,
        allowInsecure: hostUrl.startsWith('http://'),
        // The SDK's default HTTP timeout is 30s. The payer-funded entity-create
        // flow (XRPL `execute-create`) has the validator `submitAndWait` the
        // relayed funding tx AND finalize the per-entity DKG multisig on-chain,
        // which routinely runs past 30s. Without a bump, createAccount/createToken
        // abort mid-finalize ("Request timeout") even though the chain work
        // eventually succeeds. 180s matches the deploy scripts' posture.
        timeout: 180000,
        // An empty `pathPrefix` means the SDK calls `${hostUrl}/api/<x>`,
        // which is what the cluster ingress accepts.
        pathPrefix: '',
      });
      this.s.client = client;

      this.logger.log(
        `BaaS auth: ${signerInfo.chain} ${signerInfo.address}, host ${hostUrl}, appId ${presetAppId}`,
      );

      // ── Web3 challenge-response (Face A: smart-app → cluster) ─────────────
      // `BaasClient.authenticate` performs the three-step flow defined by the
      // BaaS host's `/api/auth/*` endpoints:
      //
      //   1. POST /api/auth/challenge  { chain, walletAddress, appId }
      //        → { challengeId, message }
      //   2. signPurpose('login-challenge', message)
      //        → hex-encoded signature
      //   3. POST /api/auth/verify     { challengeId, signature, publicKey }
      //        → { token, sessionInfo }
      //
      // `signerInfo.signPurpose` comes from the SDK's signers: it checks that
      // the challenge names this wallet, then signs the purpose preimage. The
      // validators refuse a key's signature over the bare message. No preimage
      // or hex encoding belongs in this file.
      this.logger.log('BaaS auth step 1/3: requesting challenge from host…');
      const authResult = await client.authenticate({
        chain: signerInfo.chain,
        walletAddress: signerInfo.address,
        publicKey: signerInfo.publicKey,
        signPurpose: (purpose, message) => {
          this.logger.log(
            `BaaS auth step 2/3: signing challenge (${message.length} chars) with ${signerInfo.chain} wallet`,
          );
          return signerInfo.signPurpose(purpose, message);
        },
      });
      this.s.sessionToken = authResult.token;
      this.logger.log('BaaS auth step 3/3: challenge verified → session token cached');

      this.s.appId = presetAppId;
      client.setAppId(presetAppId);
      this.logger.log(`Bound to existing smart-app ${presetAppId}`);
      this.reconnectAttempt = 0;
    } catch (error: unknown) {
      this.s.client = null;
      this.s.appId = null;
      this.scheduleReconnect((error as Error).message);
    }
  }

  // ── Session re-authentication ──────────────────────────────────────────────
  //
  // The Face A session token has a finite TTL (~hours) and the SDK does NOT
  // auto-refresh it. Once it expires, every SDK call throws "Invalid or expired
  // authentication token"; the proxy methods catch that, return null, and the
  // BaasController silently falls back to its in-memory store — so writes
  // return 201 but are lost on the next restart. `withReauth` closes that gap:
  // it catches the auth-expiry error once, re-authenticates with the cached
  // signer, and retries the operation, so cluster writes keep persisting for the
  // full lifetime of the process (not just the first few hours after boot).

  /** True when an error is an expired/missing-session auth failure (vs a real op error). */
  isAuthError(error: unknown): boolean {
    const e = error as { message?: string; statusCode?: number };
    return (
      e?.statusCode === 401 ||
      /invalid or expired authentication token|authentication required|unauthor/i.test(
        e?.message ?? '',
      )
    );
  }

  /** Re-run the Face A web3 challenge-response with the cached signer to mint a fresh session token. */
  async reauthenticate(): Promise<void> {
    const { client, signerInfo } = this.s;
    if (!client || !signerInfo) {
      throw new Error('cannot re-authenticate BaaS session: no client or signer available');
    }
    this.logger.warn('BaaS session token expired — re-authenticating…');
    const authResult = await client.authenticate({
      chain: signerInfo.chain,
      walletAddress: signerInfo.address,
      publicKey: signerInfo.publicKey,
      signPurpose: (purpose, message) => signerInfo.signPurpose(purpose, message),
    });
    this.s.sessionToken = authResult.token;
    this.logger.log('BaaS session re-authenticated.');
  }

  /** Run an SDK operation; on auth-expiry, re-authenticate once and retry it. */
  async withReauth<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (error) {
      if (this.isAuthError(error)) {
        await this.reauthenticate();
        return await op();
      }
      throw error;
    }
  }
}
