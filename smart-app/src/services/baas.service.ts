import {
  BadRequestException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationShutdown,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BaasClient,
  forToken,
  forAccount,
  forTopic,
  Rules,
  type Web3Signer,
  type BaasDocument,
  type BaasMerkleProof,
  type BaasInsertResult,
  type BaasUpdateResult,
  type BaasDeleteResult,
  type RuleRef,
  type ValidatorRules,
  type BaasFunctionRuntime,
  type BaasFunctionDeployRequest,
  type BaasFunctionResources,
  type BaasFunctionLogOptions,
  type BaasFunctionCode,
  type BaasFunctionDeployResult,
  type BaasFunctionInfo,
  type FundWith,
  type PreparedTransaction,
  type CustomerScopedBaasClient,
  ErrorCode,
  SmartEngineError,
  xrplWalletFundWith,
} from '@hsuite/smart-engines-sdk';
import type { EnvConfig } from '../config/env-validation';
import { BaasAuthService, type BaasAuthState } from './baas-auth.service';

/**
 * BaaS Service — NestJS wrapper around the SDK's `BaasClient`.
 *
 * Builds an XRPL Web3 signer from env, authenticates against the smart-host,
 * binds to the `SUBSCRIPTION_APP_ID` that `hsuite subscribe` created (the host
 * never allocates an app, and there is no free tier), and exposes typed SDK
 * proxies for db, storage, messaging, functions and entities. The in-memory
 * stores serve only open mode, i.e. when no credentials are configured at all.
 */
@Injectable()
export class BaasService implements OnModuleInit, OnApplicationShutdown, BaasAuthState {
  private readonly logger = new Logger(BaasService.name);
  /**
   * Auth/session primitives (lifecycle, web3 auth, reauth, withReauth) were
   * extracted to {@link BaasAuthService}; this facade keeps its
   * full public API and DELEGATES to that injectable. BaasService remains the
   * OWNER of the live session state below — it binds itself (as the shared
   * {@link BaasAuthState}) into the auth service so a poke on this facade and a
   * read inside the moved primitives see the same fields. Optional + lazily
   * self-constructed so `new BaasService(config)` (used by the specs) still
   * works without DI supplying the second arg.
   */
  private readonly auth: BaasAuthService;
  client: BaasClient | null = null;
  appId: string | null = null;
  /**
   * Cached Web3 signer, kept so the service can re-authenticate when the Face A
   * session token (smart-app → cluster) expires. The SDK client re-authenticates
   * on a 401 by itself; {@link withReauth} is this app's one extra attempt when
   * an auth error still surfaces.
   */
  signerInfo: Web3Signer | null = null;
  /**
   * Cached Face A session token (smart-app → cluster), captured from
   * `authenticate()` so raw HTTP passthroughs (e.g. binary storage download,
   * which the SDK's JSON-only HttpClient can't carry) can reuse the same
   * session. Refreshed by {@link reauthenticate}.
   */
  sessionToken: string | null = null;
  /** Cache of canonical published rule references, one per entity type. */
  private readonly ruleRefCache = new Map<'token' | 'account' | 'topic' | 'agent', RuleRef>();

  constructor(
    private readonly configService: ConfigService<EnvConfig>,
    auth?: BaasAuthService,
  ) {
    // DI supplies `auth` at runtime (registered in BaasModule). The two specs
    // construct `new BaasService(config)` with no second arg, so self-construct
    // an equivalent instance from the same ConfigService. Either way this facade
    // owns the session state and binds itself in, so the moved primitives
    // operate on the very fields the specs poke on this instance.
    this.auth = auth ?? new BaasAuthService(configService);
    this.auth.bind(this as BaasAuthState);
  }

  async onModuleInit() {
    await this.auth.connect();
  }

  onApplicationShutdown(): void {
    this.auth.stop();
  }

  // ── Session re-authentication ──────────────────────────────────────────────
  //
  // The Face A session token expires after a few hours. The SDK client
  // re-authenticates on a 401 itself; if an auth error still surfaces,
  // `withReauth` re-authenticates once with the cached signer and retries.

  /** Re-run the Face A web3 challenge-response with the cached signer. @see BaasAuthService.reauthenticate */
  private reauthenticate(): Promise<void> {
    return this.auth.reauthenticate();
  }

  /** Run an SDK operation; on auth-expiry, re-authenticate once and retry it. @see BaasAuthService.withReauth */
  private withReauth<T>(op: () => Promise<T>): Promise<T> {
    return this.auth.withReauth(op);
  }

  /**
   * Run a customer-scoped data-plane op (db / storage / messaging) with the
   * {@link withReauth} retry posture. The cluster's answer is the only answer:
   * a 404 is a {@link NotFoundException} (`notFound`), any other 4xx is the
   * host's own verdict and is rethrown verbatim (the global filter maps the
   * status), and no answer at all is a 503.
   *
   * Never `null`, never a fallback: the in-memory stores are ONE namespace
   * shared by every caller, so a cluster-mode customer served from them can
   * read, overwrite and delete what another customer wrote there.
   * They serve open mode only.
   */
  private async dataPlaneCall<T>(label: string, op: () => Promise<T>, notFound?: string): Promise<T> {
    if (!this.client || !this.appId) {
      throw new ServiceUnavailableException(`${label}: this smart-app is not registered against a cluster`);
    }
    try {
      return await this.withReauth(op);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (this.isNotFound(error)) throw new NotFoundException(notFound ?? `${label}: not found on the cluster`);
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) throw error;
      this.logger.warn(`${label} error: ${(error as Error).message}`);
      throw new ServiceUnavailableException(`${label}: the cluster did not answer — try again shortly`);
    }
  }

  isRegistered(): boolean {
    return this.appId !== null && this.client !== null;
  }

  /**
   * Open mode — the zero-credential, single-tenant local sandbox where every
   * route passes unauthenticated — is decided by CONFIGURATION: the app holds
   * no credential at all (no cluster credentials, no `VALIDATOR_API_KEY`).
   * Never by whether boot auth happened to succeed: an app with credentials
   * whose authentication failed (a host blip at boot) is unregistered, NOT
   * open, and the guards answer it with 503 instead of serving anonymous
   * callers with the app's key and one shared in-memory namespace. It retries
   * the cluster in the background (`BaasAuthService`).
   */
  isOpenMode(): boolean {
    return !this.isRegistered() && !this.auth.holdsAppCredential();
  }

  /**
   * The underlying BaasClient, authenticated as the app. Not a way out of a
   * customer's scope: inside a customer request the SDK's
   * `SdkRequestContextInterceptor` (registered globally in `AppModule`) holds the
   * caller's session, and the client forwards it on every call to a
   * customer-scoped plane (db, storage, messaging, functions, entities, records,
   * receipts) and refuses a platform-paid write relayed for that customer. A
   * call that is genuinely the app's own inside a customer request must say so
   * with `{ asApp: true }` and a comment justifying it; this app has none.
   * Routes marked `@AppOwnerOnly()` carry no customer context, so their calls
   * are the app's own.
   */
  getBaasClient(): BaasClient | null {
    return this.client;
  }

  getAppId(): string | null {
    return this.appId;
  }

  /**
   * The app acting FOR one customer. The SDK view keeps the app's own bearer
   * and adds the customer's session as `X-Customer-Session-Token` on every
   * call, so the host binds a write to that customer and scopes every read,
   * update and delete to their rows — anyone else's id is a 404.
   * Every data-plane call this app makes for an end user goes
   * through here, explicitly, even though the SDK's request context would
   * forward the same session ambiently: the explicit path is what keeps a call
   * scoped when it runs outside the context (a test, a background job) and
   * fails closed instead. The two never double-apply: an explicit
   * `customerToken` wins and the ambient one is skipped (SDK
   * `ambientCustomerToken`).
   *
   * Fail closed: no token is a 401, never a silent downgrade to the app's
   * tenant-wide authority. `customerToken` is the bearer the global
   * `CustomerSessionGuard` validated on this request.
   */
  forCustomer(customerToken: string | undefined): CustomerScopedBaasClient {
    if (!this.client) {
      throw new ServiceUnavailableException('BaaS client not registered');
    }
    if (!customerToken) {
      throw new UnauthorizedException(
        'a customer-session bearer is required: this call acts for an end user and never runs with the app\'s own authority',
      );
    }
    return this.client.forCustomer(customerToken);
  }

  /**
   * The app's own XRPL treasury address — the wallet derived from `XRPL_SEED`
   * that authenticates Face A AND pays for APP-OWNED entity creates (the
   * `payerAccountId` for the app-as-payer two-phase agent create). `null` in the
   * zero-cred boot (no signer), which is exactly when the app-as-payer path is
   * not taken. Sourced from the cached {@link signerInfo} so it can never drift
   * from the key that actually signs.
   */
  getAppXrplAddress(): string | null {
    return this.signerInfo?.address ?? null;
  }

  getHostUrl(): string | null {
    return this.configService.get<string>('SMART_HOST_URL') ?? null;
  }

  // ── Rule publishing ───────────────────────────────────────────────────────

  /**
   * Get (or publish-then-cache) the canonical `RuleRef` for a given entity type.
   *
   * @throws if BaaS is not registered.
   */
  async getOrPublishRuleRef(type: 'token' | 'account' | 'topic' | 'agent'): Promise<RuleRef> {
    if (!this.isRegistered() || !this.client) {
      throw new Error(
        'BaaS is not registered — cannot publish a rule. Run `hsuite init` then ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before using the decentralized create path.',
      );
    }

    const cached = this.ruleRefCache.get(type);
    if (cached) return cached;

    let rule: ValidatorRules;
    switch (type) {
      case 'token':
        rule = forToken()
          .withOperations({ mint: { enabled: true }, transfer: { enabled: true } })
          .build();
        break;
      case 'account':
        rule = forAccount().withOperations({ transfer: { enabled: true } }).build();
        break;
      case 'topic':
        rule = forTopic().withOperations({ submit: { enabled: true } }).build();
        break;
      case 'agent':
        // Since SDK 10, `build()` refuses an agent rule
        // that grants no action type, and one that allows `transfer` with no
        // recipient allow-list. The template stays INERT, as it was at the gate
        // before (no action type = every op denied): the SDK's own canonical
        // default-deny shape (`buildDefaultAgentValidatorRules`) — `transfer`
        // only, to the `__deny_all__` sentinel no chain address equals, so every
        // op is still denied. A fork grants real authority by replacing both.
        rule = Rules.forAgent()
          .withSecurity('full')
          .withController('owner')
          .withAgentType('custom')
          .withName('Boilerplate Template Agent')
          .withActionTypeRestrictions({ allowed: ['transfer'] })
          .withRecipientAllowlist({ addresses: ['__deny_all__'] })
          .build() as unknown as ValidatorRules;
        break;
    }

    this.logger.log(`Publishing canonical ${type} rule to the cluster…`);
    const { ruleRef } = await this.withReauth(() => this.client!.rules.publish(rule));
    this.ruleRefCache.set(type, ruleRef);
    this.logger.log(
      `Published ${type} rule → ruleRef ${ruleRef.chain}:${ruleRef.topicId}@${ruleRef.consensusTimestamp}`,
    );
    return ruleRef;
  }

  /**
   * Get (or publish-then-cache) the canonical agent ruleRef.
   * Alias of {@link getOrPublishRuleRef}('agent').
   */
  getOrPublishAgentRuleRef(): Promise<RuleRef> {
    return this.getOrPublishRuleRef('agent');
  }

  // ── App-as-payer funding ──────────────────────────────────────────────────

  /**
   * The payer for an APP-PAID single-shot create: `POST /api/accounts` and
   * `POST /api/tokens`, both app-owner only, where the smart-app pays for its
   * own entity.
   *
   * These routes pay with `fundWith` (prepare → the payer funds → execute):
   * the app pays from its own key. The only chain key this app holds is its
   * XRPL one (XRPL_SEED), so it can pay on xrpl only. Any other chain is
   * refused here, before the SDK's prepare step runs a DKG for an entity
   * nobody can fund.
   */
  appPaidCreateFunding(chain: string, entity: 'account' | 'token'): { payerAccountId: string; fundWith: FundWith } {
    if (chain !== 'xrpl') {
      throw new BadRequestException(
        `chain=${chain}: the app pays for its own ${entity} creates and holds only an XRPL key (XRPL_SEED), ` +
          `so it can pay on xrpl only. Create it with a wallet that pays on ${chain}: ` +
          `POST /entities/prepare-${entity} → /entities/finalize-${entity}.`,
      );
    }
    const payerAccountId = this.getAppXrplAddress();
    if (!payerAccountId) {
      throw new ServiceUnavailableException('app-paid XRPL create: no app XRPL signer is configured (set XRPL_SEED)');
    }
    return { payerAccountId, fundWith: this.buildAppXrplFundWith() };
  }

  /**
   * Build a server-side `fundWith` that signs the prepared XRPL funding tx with
   * the app's own XRPL treasury key.
   *
   * The tx comes back from the host, so the SDK's `xrplWalletFundWith` checks it
   * before the treasury key signs: exactly one plain XRP `Payment` from the app
   * to the address being created, for exactly the reserve the prepare declared,
   * with no extra fields (`SendMax` / `Paths` / `DeliverMin` / `Memos`), no
   * flags, and a fee under its 5000-drop ceiling. Its refusal is a 400 here.
   */
  buildAppXrplFundWith(): FundWith {
    const wallet = this.signerInfo?.wallet;
    if (!wallet) {
      throw new ServiceUnavailableException(
        'app-as-payer XRPL fundWith requested but no app XRPL signer is configured — ' +
          'set XRPL_SEED so the smart-app can sign the payer-funded entity-creation tx.',
      );
    }
    const sign = xrplWalletFundWith(wallet);
    return async (prepared: PreparedTransaction[], ctx) => {
      try {
        const signed = await sign(prepared, ctx);
        this.logger.log(`signed funding tx with ${wallet.classicAddress}`);
        return signed;
      } catch (error) {
        if (error instanceof SmartEngineError && error.code === ErrorCode.VALIDATION_ERROR) {
          throw new BadRequestException(`app-as-payer XRPL fundWith refused the prepared tx: ${error.message}`);
        }
        throw error;
      }
    };
  }

  // ── DB proxy ─────────────────────────────────────────────────────────────
  //
  // Every db call is a customer's: the host binds an insert
  // to the forwarded customer and scopes every read / update / delete / proof to
  // their rows. There is no app-authority db path behind the /baas/db routes.

  async dbInsert(
    collection: string,
    document: Record<string, unknown>,
    customerToken: string | undefined,
  ): Promise<BaasInsertResult> {
    const db = this.forCustomer(customerToken).db;
    return this.dataPlaneCall(`db.insert ${collection}`, () => db.insert(collection, document));
  }

  /**
   * True when a cluster error means the document does not exist (an authoritative
   * answer) rather than the cluster being unreachable.
   */
  private isNotFound(error: unknown): boolean {
    const e = error as { status?: number; statusCode?: number; message?: string };
    return (
      e?.status === 404 ||
      e?.statusCode === 404 ||
      /not found|document not found/i.test(e?.message ?? '')
    );
  }

  async dbUpdate(
    collection: string,
    id: string,
    document: Record<string, unknown>,
    customerToken: string | undefined,
  ): Promise<BaasUpdateResult> {
    const db = this.forCustomer(customerToken).db;
    return this.dataPlaneCall(
      `db.update ${collection}/${id}`,
      () => db.update(collection, id, document),
      `record ${collection}/${id} not found on the cluster (was it deleted?)`,
    );
  }

  async dbDelete(collection: string, id: string, customerToken: string | undefined): Promise<BaasDeleteResult> {
    const db = this.forCustomer(customerToken).db;
    return this.dataPlaneCall(
      `db.delete ${collection}/${id}`,
      () => db.delete(collection, id),
      `record ${collection}/${id} not found on the cluster (was it deleted?)`,
    );
  }

  /** The caller's documents in a collection. An array — even empty — is the cluster's authoritative answer. */
  async dbFind(
    collection: string,
    customerToken: string | undefined,
    query?: Record<string, unknown>,
  ): Promise<unknown[]> {
    const db = this.forCustomer(customerToken).db;
    const result = await this.dataPlaneCall(`db.find ${collection}`, () => db.find(collection, query));
    return result.documents;
  }

  /**
   * Look up one of the caller's documents by `_id`, as a
   * `find({ _id: id }, { limit: 1 })` (written before SDK 11 added `db.findOne`
   * and `db.getDocument`).
   * `null` = the cluster answered and the document is absent (or not the
   * caller's); an unreachable cluster throws.
   */
  async dbFindOne(collection: string, id: string, customerToken: string | undefined): Promise<BaasDocument | null> {
    const db = this.forCustomer(customerToken).db;
    try {
      const result = await this.dataPlaneCall(`db.findOne ${collection}/${id}`, () =>
        db.find(collection, { _id: id }, { limit: 1 }),
      );
      return result.documents[0] ?? null;
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  /**
   * Fetch the REAL Merkle inclusion proof for one of the caller's documents.
   *
   * A read (`db.find`) carries no proof — a SELECT mints no StateTransition —
   * which is why a read previously had to either show nothing or synthesize a
   * client-side SHA-256 (a `leaf === root` placeholder that proves nothing).
   * But the cluster CAN prove an existing document's membership in the current
   * Merkle tree: `db.getDocumentProof(collection, id)` → `{ proof }`.
   * Surfacing the genuine `{ root, leaf, siblings, path }` makes the read's
   * inclusion proof verifiable (walk leaf+siblings in path order → root),
   * matching the richness of a create/update's `stateTransition.proof`.
   *
   * Returns `null` when the cluster answered 404 (no such document, or not the
   * caller's) — the controller then 404s and the frontend degrades to its
   * honest in-memory hash instead of faking a cluster proof. An unreachable
   * cluster throws.
   */
  async dbGetProof(
    collection: string,
    documentId: string,
    customerToken: string | undefined,
  ): Promise<BaasMerkleProof | null> {
    const db = this.forCustomer(customerToken).db;
    try {
      const res = await this.dataPlaneCall(`db.getDocumentProof ${collection}/${documentId}`, () =>
        db.getDocumentProof(collection, documentId),
      );
      return res?.proof ?? null;
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  // ── Storage proxy ─────────────────────────────────────────────────────────
  //
  // Customer-scoped like the db plane: the host lists, serves and deletes only
  // the caller's own files.

  async storageUpload(
    file: Buffer,
    filename: string,
    metadata: Record<string, string> | undefined,
    customerToken: string | undefined,
  ): Promise<unknown> {
    const storage = this.forCustomer(customerToken).storage;
    return this.dataPlaneCall(`storage.upload ${filename}`, () => storage.upload(file, filename, metadata));
  }

  /**
   * Download one of the caller's stored files from the cluster.
   *
   * Returns `{ buffer, contentType }`; throws `NotFoundException` on a 404 and
   * a 503 when the cluster does not answer.
   */
  async storageDownload(
    cid: string,
    customerToken: string | undefined,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    const storage = this.forCustomer(customerToken).storage;
    const result = await this.dataPlaneCall(
      `storage.download ${cid}`,
      () => storage.downloadWithMeta(cid),
      `file ${cid} not found on the cluster (was it deleted?)`,
    );
    return {
      buffer: Buffer.from(result.bytes),
      contentType: result.contentType ?? 'application/octet-stream',
    };
  }

  async storageList(customerToken: string | undefined): Promise<unknown[]> {
    const storage = this.forCustomer(customerToken).storage;
    const result = await this.dataPlaneCall('storage.list', () => storage.listFiles());
    return result.files ?? [];
  }

  /** Delete one of the caller's files. 404 when it is absent (or not theirs). */
  async storageDelete(cid: string, customerToken: string | undefined): Promise<{ success: boolean }> {
    const storage = this.forCustomer(customerToken).storage;
    const result = await this.dataPlaneCall(
      `storage.delete ${cid}`,
      () => storage.delete(cid),
      `file ${cid} not found`,
    );
    return { success: result.success ?? true };
  }

  // ── Messaging proxy ───────────────────────────────────────────────────────

  async publish(
    channel: string,
    message: Record<string, unknown>,
    customerToken: string | undefined,
  ): Promise<unknown> {
    const messaging = this.forCustomer(customerToken).messaging;
    return this.dataPlaneCall(`messaging.publish ${channel}`, () => messaging.publish(channel, message));
  }

  async messagingHistory(
    channel: string,
    limit: number | undefined,
    customerToken: string | undefined,
  ): Promise<unknown[]> {
    const messaging = this.forCustomer(customerToken).messaging;
    const result = await this.dataPlaneCall(`messaging.history ${channel}`, () =>
      messaging.getHistory(channel, limit ? { limit } : undefined),
    );
    return result.messages ?? [];
  }

  // ── Functions proxy ───────────────────────────────────────────────────────
  //
  // Every functions call behind the /functions routes is a customer's,
  // so each one goes through {@link forCustomer}:
  //  - deploy binds the function to that customer (the host's `deployingCustomer`),
  //    so a same-name deploy by another customer is a DIFFERENT function, never a
  //    replacement of theirs, and the per-customer function cap applies;
  //  - list / get / getCode / logs see that customer's functions plus the app's
  //    shared ones, and on a shared function only that customer's own runs;
  //  - delete, pause and resume reach only that customer's own functions (a
  //    shared one is a 404), and the pause is the host's own flag;
  //  - invoke / eval run and meter as that customer.
  // There is no app-owned (`appOwned: true`) deploy behind any route: an
  // app-owned function is readable and invocable by EVERY customer, so it is
  // never what a customer's deploy becomes. The cluster's answer is the only
  // answer here, exactly as on the db plane ({@link dataPlaneCall}): a 404 is a
  // NotFoundException, any other 4xx is the host's own verdict (quota 429,
  // function limit 400, 403, 409 paused) rethrown verbatim, no answer is a 503.

  private functionsCall<T>(
    label: string,
    customerToken: string | undefined,
    op: (functions: CustomerScopedBaasClient['functions']) => Promise<T>,
  ): Promise<T> {
    const functions = this.forCustomer(customerToken).functions;
    return this.dataPlaneCall(`functions.${label}`, () => op(functions));
  }

  async functionsDeploy(
    body: {
      name: string;
      code: string;
      runtime?: string;
      triggers?: unknown[];
      resources?: Record<string, unknown>;
    },
    customerToken: string | undefined,
  ): Promise<BaasFunctionDeployResult> {
    return this.functionsCall('deploy', customerToken, (functions) =>
      functions.deploy({
        name: body.name,
        code: body.code,
        codeType: 'inline',
        runtime: (body.runtime as BaasFunctionRuntime) ?? 'nodejs20',
        triggers: body.triggers as BaasFunctionDeployRequest['triggers'],
        resources: body.resources as Partial<BaasFunctionResources> | undefined,
      }),
    );
  }

  async functionsList(customerToken: string | undefined): Promise<unknown> {
    return this.functionsCall('list', customerToken, (functions) => functions.list());
  }

  async functionsGet(functionId: string, customerToken: string | undefined): Promise<BaasFunctionInfo> {
    return this.functionsCall(`get ${functionId}`, customerToken, (functions) => functions.get(functionId));
  }

  /** Host-stored source for a function the caller may see (`{ functionId, code, codeHash }`). */
  async functionsGetCode(functionId: string, customerToken: string | undefined): Promise<BaasFunctionCode> {
    return this.functionsCall(`getCode ${functionId}`, customerToken, (functions) =>
      functions.getCode(functionId),
    );
  }

  async functionsInvoke(
    functionId: string,
    input: unknown,
    customerToken: string | undefined,
  ): Promise<unknown> {
    return this.functionsCall(`invoke ${functionId}`, customerToken, (functions) =>
      functions.invoke(functionId, input ?? {}),
    );
  }

  /**
   * One-shot ephemeral eval: run code on the host without persisting a function.
   */
  async functionsEval(
    body: {
      name?: string;
      code: string;
      runtime?: string;
      resources?: Record<string, unknown>;
      input?: unknown;
    },
    customerToken: string | undefined,
  ): Promise<unknown> {
    return this.functionsCall('eval', customerToken, (functions) =>
      functions.eval({
        name: body.name,
        code: body.code,
        runtime: (body.runtime as BaasFunctionRuntime) ?? 'nodejs20',
        resources: body.resources as Partial<BaasFunctionResources> | undefined,
        input: body.input as Record<string, unknown> | undefined,
      }),
    );
  }

  async functionsLogs(
    functionId: string,
    opts: { limit?: number; level?: string; requestId?: string } | undefined,
    customerToken: string | undefined,
  ): Promise<unknown> {
    return this.functionsCall(`logs ${functionId}`, customerToken, (functions) =>
      functions.getLogs(functionId, opts as BaasFunctionLogOptions | undefined),
    );
  }

  async functionsDelete(functionId: string, customerToken: string | undefined): Promise<unknown> {
    return this.functionsCall(`delete ${functionId}`, customerToken, (functions) =>
      functions.delete(functionId),
    );
  }

  /** Pause on the host: it refuses every invoke (409) until resumed. Owner only; else 404. */
  async functionsPause(functionId: string, customerToken: string | undefined): Promise<BaasFunctionInfo> {
    return this.functionsCall(`pause ${functionId}`, customerToken, (functions) => functions.pause(functionId));
  }

  /** Resume on the host — the inverse of {@link functionsPause}, same authorization. */
  async functionsResume(functionId: string, customerToken: string | undefined): Promise<BaasFunctionInfo> {
    return this.functionsCall(`resume ${functionId}`, customerToken, (functions) => functions.resume(functionId));
  }

  /**
   * Resolve the connected customer's wallet address from a raw bearer. Returns
   * `undefined` when not registered, missing bearer, or the host rejects the
   * token.
   */
  async resolveCustomerAddress(bearer?: string): Promise<string | undefined> {
    if (!bearer || !this.isRegistered()) return undefined;
    const client = this.getBaasClient();
    if (!client) return undefined;
    try {
      const session = await client.customerSession.validate(bearer);
      return session.customerAddress;
    } catch {
      return undefined;
    }
  }

  // ── Signer detection ─────────────────────────────────────────────────────
}
