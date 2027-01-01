# @hsuite/smart-engines-sdk — working reference

How to write correct code against the SDK this repo uses. Verified against SDK 11.1.0 on
2026-11-09. **When this doc and the installed package disagree, the package wins**: grep
`smart-app/node_modules/@hsuite/smart-engines-sdk/dist/index.d.ts` (and `dist/nestjs/index.d.ts`)
before writing a call you haven't seen used here (`AGENTS.md` "Rules of evidence").

Package facts (the installed `package.json`):

- Entry points: root, `/nestjs`, `/customer-session` (the only one the dapp may import),
  `/entity-create-intent`, `/pqc-verify`, `/pqc-verify-envelope`, `/ipfs-access-key`,
  `/k8s-secret-reader`.
- Peers: `xrpl` and `zod` required; `@hashgraph/sdk`, `rxjs`, `@nestjs/common`, `@nestjs/core`
  optional. Supported Node lines: its `engines` field.

## Call the engines only through the SDK

`smart-app/src/__tests__/sdk-only-engines-access.spec.ts` fails `npm test` when any non-test `.ts`
in `smart-app/src` or `ionic-dapp/src` holds a string naming an engines route
(`/api/(v3|functions|auth|entities|agents|receipts|transactions|baas|discovery|rules)/…`) or reaches
into the SDK's transport (`as unknown as { http: … }`). Call the typed method instead; if there
is none, that is an SDK gap. Your app's own routes must stay off those prefixes too (`/agents`,
not `/api/agents`). This is the `AGENTS.md` invariant "SDK-only".

## The two client profiles

| | `BaasClient` | `SmartEngineClient` |
|---|---|---|
| Profile | **App-as-proxy: the one a fork uses** | Validator-direct, in-cluster only |
| Config | `BaasClientConfig` → `hostUrl` | `SmartEngineClientConfig` → `validatorBaseUrl` |
| Behind a gateway URL | Works (`pathPrefix: '/host'`) | 404s everything: the gateway does not expose the raw tier |

Building app features? `BaasClient`. It has no `transactions` sub-client: value movement is on
`entities` and returns prepared bytes for the caller to sign. `SmartEngineClient` needs an explicit
validator origin (`validatorBaseUrl`, or `SmartEngineClient.connectToNetwork(...)` from the on-chain
registry).

## Getting a client

```ts
import { BaasClient } from '@hsuite/smart-engines-sdk';

// Zero-config: discovers a cluster, returns a gateway client with pathPrefix '/host' set for you.
const baas = await BaasClient.connectToCluster({ network: 'testnet' });
```

This repo constructs it directly (`smart-app/src/services/baas-auth.service.ts`):

```ts
const client = new BaasClient({
  hostUrl,                    // SMART_HOST_URL
  appId,                      // SUBSCRIPTION_APP_ID
  allowInsecure: hostUrl.startsWith('http://'),
  timeout: 180_000,           // see footgun "timeout"
  pathPrefix: '',             // direct host: the AGENTS.md invariant "SDK pathPrefix stays ''"
});
```

A deployed pod uses `BaasClient.fromEnv(process.env, { timeout: 180000 })` (platform-injected
`APP_TOKEN_FILE` + `SMART_HOST_URL` + `APP_ID`; the platform refreshes the token in that file).

**App auth (Face A).** `client.authenticate({ chain, walletAddress, publicKey, signPurpose })` runs
the app's challenge-response; `createXrplWeb3Signer(seed)` or, for a hex key, `createXrplKeySigner`
(root exports) builds the signer. A key held in code signs only for a named purpose
(`'login-challenge'` here), never bare text: the validators refuse a key's signature over the bare
message. `signFn` is for wallets, which sign under their own framing. The client
re-authenticates on a 401 by itself; `baas-auth.service.ts` owns the lifecycle and the
`withReauth` wrapper, so extend it rather than re-implementing.

## BaasClient sub-clients

High-traffic subset; the full surface is in `dist/index.d.ts`. Every method takes `HttpCallOptions`
last (see Identity forwarding).

| Sub-client | Key methods | Notes |
|---|---|---|
| `db` | `insert(collection, doc)`, `find(collection, query?, options?)`, `findOne`, `getDocument(collection, id)`, `update(collection, id, updates)`, `delete(collection, id)` | `find` → `{ documents, count, limit, skip }`, each row `{ _id, data, … }`. Merkle: `getDocumentProof`, `getStateRoot`, `getStateTransitions`. Sharing: `createCollection(name, { shared })`, `setCollectionShared` |
| `records` | `list(namespace)`, `get(namespace, id)`, `compareAndSet(namespace, id, mutation)`, `purge` | Durable records; on `forCustomer` too |
| `receipts` | `getLatestEpoch()`, `getEpoch(n)`, `getDocumentReceipt(collection, id)` | On `forCustomer` too |
| `storage` | `upload(file, filename, options?: { shared? })`, `download(cid)`, `downloadWithMeta(cid)`, `listFiles()`, `setShared` | Only the app acting as itself may set `shared`; a customer-scoped upload naming it is a 403 |
| `functions` | `deploy(request)`, `invoke(id, payload?)`, `eval(request)`, `list` / `get` / `getCode` / `getLogs`, `pause` / `resume` / `delete` | `deploy` requires `runtime` and `codeType`; triggers are `triggers[].type` (`http` \| `schedule` \| `event` \| `webhook`). `signCode(code)` for signed deploys |
| `messaging` | `createChannel(config)`, `publish(channel, message, metadata?)`, `getHistory(channel)` → `{ messages }` | Channels are addressed by name; presence via `setPresence` / `getPresence` |
| `deployment` | `deploy`, `status`, `update`, `rollback`, `suspend` / `resume`, `setWebhook`, `setListing`, `setAgentCreation`, `listMarketplace` | App-authority only; not on `forCustomer` |
| `customerSession` | `challenge({ appId, chain, address })`, `verify(req)`, `login(...)`, `validate(bearer)`, `end(bearer)` | Face-B sessions; the backend uses `validate`. Not on `forCustomer`. The browser uses `CustomerSessionClient` from `/customer-session` instead (Customer sign-in, below) |
| `rules` | `publish(rule, opts?)`, `simulate(params)`, `listByOwner(filter?)`, `get(consensusTimestamp)`, `getVersionHistory` | Pairs with the authoring builders (Rules, below) |
| `entities` | `create{Token,Account,Topic,Agent}`, `prepareCreate*` → `executeCreate*`, `get`, `listByOwner`, `delete(id, { force? }, opts)`, `restore` | Creates return `Product \| AdmittedOperation` and wait by default (Waited creates, below). Value movement (`transfer`, `prepareWithdraw` / `executeWithdraw`) returns prepared bytes. An app's own token since SDK 16: `token.open` (Hedera, once), `token.mint`, `token.burn`, and on XRPL `token.authorize` / `freeze` / `unfreeze`; the validators sign and submit, and each call needs an `idempotencyKey`, as `trustline` (XRPL) does. `mint`, `burn` and `compliance` answer 400 on Hedera and XRPL; a rule deny is a 403 `rule_rejected` |
| `agents` | `registerWithIntent`, `get`, `list`, `fund`, `trade`, `withdraw`, `execute`, `pause` / `resume` / `revoke` / `delete`, `updateRules`, `pendingOperations`, `approve` (with the owner's signed approval) / `reject` | See `docs/ai/agents.md` |

## Identity forwarding: who a call acts as

Every call made for an end user goes through `client.forCustomer(token)` (in this app
`this.baas.forCustomer(customerToken)`, which 401s without a token instead of falling back to the
app). The view keeps the app's session in `Authorization` and sends the customer in the header each
route's tier reads. `token` is the opaque bearer from `customerSession.verify()`: never decode it
(`AGENTS.md` invariant "The customer token is opaque"). The SDK's JSDoc calls the same value a
"Mode-1 JWT".

| Tier | Option | On the wire | Routes | `forCustomer(token)` sends | The SDK refuses |
|---|---|---|---|---|---|
| **Scope** | `customerToken` | `X-Customer-Session-Token` | `db`, `storage`, `messaging`, `functions`, `records`, `receipts`, `rules`, every `entities` / `agents` GET | the token | — |
| **Claim** | `customerClaim` | `X-Customer-Session-Claim` only | every entity create (`create*`, `prepareCreate*`, `executeCreate*`, any type) and every `agents` write (register, fund, trade, execute, withdraw, pause, resume, revoke, delete, rules, approvals) | the claim, no token | a platform-paid one without `sponsorCustomerWrite` |
| **Principal** | `onBehalfOf` | `Authorization: Bearer <token>` (replaces the app's) + the claim | `entities.transfer`, `prepareWithdraw`, `executeWithdraw`, `mint`, `burn`, `compliance`, `trustline`, `delete`, `restore` | nothing: pass `{ onBehalfOf: token }` per call | the call without `onBehalfOf`; `onBehalfOf` on any platform-paid route |
| **Sponsor** | `sponsorCustomerWrite: true` | `X-Platform-Paid-Sponsor: app` | platform-paid writes: `rules.publish`, single-shot `entities.create*`, every `prepareCreate*`, `agents.register` | not set: pass it per call | a platform-paid write that carries a customer (explicit or ambient) without it |

What the tiers mean on the host:

- **Scope** binds a write to the customer; their reads see only their objects (anyone else's id is
  a 404). A function deploy is theirs (`deployingCustomer`); they see their own functions plus the
  app's shared ones.
- **Claim** is the app vouching. The customer **owns** an agent and a two-phase (prepare/execute)
  entity. A single-shot token / account / topic stays app-owned, with the customer attributed.
  A customer's two-phase draft is finalized only through that same customer's claim.
- **Principal** acts as the bearer's wallet. This app's one call site is the entity delete
  (`smart-app/src/modules/entities/entities.service.ts`):
  `forCustomer(t).entities.delete(id, force ? { force: true } : undefined, { onBehalfOf: t })`.
  The identity goes in the third argument; the second refuses any key but `force`.
- **Sponsor** is the app deciding to pay for that customer's write. The host then caps it per
  customer and per app. On a sponsored relay the customer rides as the claim on entities / agents
  and as the token on `rules`.

Per-call options win over the view's bound customer. Never put a customer bearer in
`headers: { Authorization }`: it skips the tiers, and on a platform-paid route the host answers 403.

**Ambient forwarding.** `AppModule` registers the SDK's `SdkRequestContextInterceptor`
(`CUSTOMER_REQUEST_ENHANCERS` in `smart-app/src/app.module.ts`), and this app's
`CustomerSessionGuard` stamps `request.customerToken`. Inside a customer request, a bare
`getBaasClient()` call that names no customer:

- on `db` / `storage` / `messaging` / `functions` / `records` / `receipts`, and on `entities` /
  `agents` GETs, goes out with the served customer's token;
- on an `entities` / `agents` write, goes out as the app (nothing is attached). Use the view;
- on a platform-paid write, is refused (403) unless it passes `sponsorCustomerWrite: true`.
  `asApp` does not lift this. Serve the route `@AppOwnerOnly()` if the app pays for itself;
- on `functions.deploy({ appOwned: true })`, is refused.

`{ asApp: true }` makes one call the app's own (no ambient customer). Use it only for data the app
owns (a config collection every customer shares) with a comment saying why; this app has none.
It carries no identity, so with `customerScope: 'strict'` the host refuses it on every data-plane
route the policy does not exempt. Calls outside any request (boot, a timer started at boot) are the
app's own. A timer or memoised value created inside a customer request inherits that customer.
`smart-app/src/services/__tests__/baas-customer-scope.wire.spec.ts` and
`smart-app/src/__tests__/customer-forwarding.wire.spec.ts` pin what goes on the wire per route.

## Who pays: platform-paid writes and `fundWith`

| Create | How to pay | Notes |
|---|---|---|
| `createToken` / `createAccount` / `createTopic` | `platformPaid: true`: single-shot, the quorum signs, the app is billed | Refused on Hedera (accounts and topics since SDK 15, tokens since SDK 16): the wallet that creates pays, in HBAR. It refuses the XRPL issuance fields (`currency`, `compliant`, `wipeable`, `creationIntent`) |
| the same three | `fundWith` (+ `payerAccountId`): the SDK runs prepare → fund → execute itself | Neither on a payer-funded chain → refused before any HTTP call. Both → refused |
| any type, XRPL | two-phase only: `prepareCreate*` → the payer signs `prepared` → `executeCreate*({ entityId, chain, signedFundingBlob })` | There is no single-shot XRPL create |
| `createAgent` | always platform-paid | `primaryChain` polkadot / bitcoin only; an XRPL agent is `prepareCreateAgent` → `executeCreateAgent` |

**A deployed app's own creates are paid by the app's own wallet** (SDK 15), never by the developer's:
the host refuses any other `payerAccountId` from an app token (403 `app-wallet-pays`). Load the keys
the platform puts in the container with `AppSigner.fromEnvironment()`
(`@hsuite/smart-engines-sdk/app-signer`), top up `signer.walletAddress('xrpl' | 'hedera')` and pass
`signer.fundWith({ chain })` to `prepareCreateAppCoSigned` / `executeCreateAppCoSigned`. This app does
not do so: its app-paid routes below need the owner's `XRPL_SEED`, so they serve a local run only.
`showcase-smart-app` has a worked example (`EntitiesService.createFromAppWallet`).

Served to a customer, every platform-paid write needs `{ sponsorCustomerWrite: true }`; the
execute half (`executeCreate*`) is claim-tier and is sent without it. This app:

- `POST /api/accounts`, `POST /api/tokens` and `POST /rules/publish` are `@AppOwnerOnly()`
  (`smart-app/src/auth/app-owner-only.ts`): only the app's owner wallet (`XRPL_SEED`), no
  customer context. `/api/accounts` and `/api/tokens` pay with the app's own XRPL key through
  `xrplWalletFundWith` (`BaasService.appPaidCreateFunding`) and answer 400 on any other chain.
- `/entities/create-*` and `/entities/prepare-*` relay a customer's create sponsored;
  `/entities/finalize-*` is unsponsored. The app records the customer as owner in
  `entity-ownership-registry.ts`.
- The token admin routes (`/api/tokens/:chain/:tokenId/*`: mint, burn, pause, freeze, KYC, wipe)
  and `POST /api/transfers` go out on `SmartEngineService` with the app's `VALIDATOR_API_KEY`, as
  the app. Build a customer's own token admin on the principal tier, not on these routes.

`xrplWalletFundWith(wallet, { maxFeeDrops? })` returns a `fundWith` that checks the prepared tx
before signing: one plain XRP `Payment` from the wallet to the entity address, for exactly the
declared reserve, no extra fields or flags, fee within `XRPL_FUND_WITH_DEFAULT_MAX_FEE_DROPS`
unless raised. It never submits. Its refusal is a `SmartEngineError` with
`ErrorCode.VALIDATION_ERROR` (this app maps it to 400).

**Agents and creation intents.** A customer's agent create carries `creationIntent`, signed by the
customer's wallet in the frontend with `signEntityCreateIntent` (`@hsuite/smart-engines-sdk/entity-create-intent`).
The host refuses a customer's agent create (403) unless the app's owner has run
`deployment.setAgentCreation(appId, 'customers')` once (default `'owner'`). This app does not set it
at boot. A rule the app publishes for a customer as their agent rule rides with
`rules.publish(rule, { creationIntent, sponsorCustomerWrite: true })` (`PublishRuleOptions`).
Registration shapes: `docs/ai/agents.md`.

## Waited creates

Every create-family method on `entities` (`createToken`, `createAccount`, `createTopic`,
`prepareCreate*`, `executeCreate*`) returns `Product | AdmittedOperation`. Where the host admits a
create asynchronously (every xrpl `prepareCreate*` /
`executeCreate*`, so also the app-paid xrpl `createAccount` / `createToken` with `fundWith`), the
SDK admits it with `{ wait: false }` and an idempotency key, follows `GET /operations/:id`, and
resolves the same product the synchronous call returned. `createAgent` is unchanged.

Narrow before reading `entityId`, `chainAccounts` or `prepared`. The helpers live on the `baas`
namespace, not the root. This app narrows in one place, `requireProduct`
(`smart-app/src/common/create-outcome.ts`):

```ts
import { baas } from '@hsuite/smart-engines-sdk';

const result = await e.createToken(req, opts);
if (baas.isAdmittedOperation(result)) {
  // not a product: result.operationId, result.status
} else {
  result.entityId;
}
```

A waited call can throw three errors a synchronous one could not. None is a plain failure:

| Thrown | Means | This app answers |
|---|---|---|
| `baas.OperationPendingError` (`operationId`, last `status`) | The wait budget (`waitTimeoutMs`, 120 s by default) ran out; the ceremony keeps running | 202 `Still processing (operationId …)`, `isRetryable: false` |
| `baas.OperationAbortedError` (`operationId`) | The journal recorded an abort: it will not finalize | 409 `Aborted (operationId …)` |
| `baas.OperationResultInvalidError` (`operationId` or none) | The create finalized but its result is unusable: an `executeCreateAgent` result without the registry `agentId` | 502 `… unusable result (operationId …)`, `isRetryable: false` |

A finalized agent's `agentId` is the registry's id, which `agents.*` resolves. It is not the
`entityId`, so never substitute one for the other.

`smart-app/src/filters/global-exception.filter.ts` maps all three by name (the `/nestjs` bundle has its
own copies), and none falls back to the in-memory store. Don't re-send a pending create from the
client: the SDK's idempotency key is per call, so a new request starts a second create. Check the
entity list instead. An explicit `{ wait: false }` returns the admission, and
`baas.operations.wait(operationId)` follows it; this app uses neither.

## Customer sign-in (Face B)

The customer signs in **against the host, from the browser**. This backend has no sign-in routes.

1. The dapp's `SmartAppAuthService` (`ionic-dapp/src/app/providers/smart-app-auth.service.ts`)
   reads `baas.appId` and `baas.hostUrl` from this backend's public `GET /api/health`. No
   `registered` / `appId` / `hostUrl` means open mode: it sends no header.
2. It runs `new CustomerSessionClient(hostUrl).login({ appId, chain, address, signFn }, 2)` from
   `@hsuite/smart-engines-sdk/customer-session`, the light browser entry (no xrpl / zod / PQC).
   `signFn` returns `{ signature, publicKey, caipChainId }` from `WALLET_PORT.signMessage`. The
   second attempt covers only the host's cross-cluster "challenge not found" 401.
3. It keeps only the bearer, in memory, and attaches it to every `smartAppUrl` request.

Server side, `CustomerSessionGuard` calls `customerSession.validate(bearer)`, which returns
`CustomerSessionInfo` (`customerAddress`, `appId`, …), and refuses a bearer minted for another app.
Map `CustomerSessionError` on `statusCode`. `sdk-only-engines-access.spec.ts` fails `npm test` if
`ionic-dapp/src` imports any SDK entry other than `/customer-session`.

## Rules

Root exports `forToken()` / `forAccount()` / `forTopic()` / `forAgent()` plus the `Rules` namespace.
Build → `client.rules.publish(rule)` → cache the returned `ruleRef` (`getOrPublishRuleRef` in
`smart-app/src/services/baas.service.ts`).

**An agent rule must grant what the agent may do.** `forAgent()…build()`, `Rules.validate` and the
platform refuse an agent rule without a non-empty `actionTypeRestrictions.allowed`, and one that
allows `transfer` without a non-empty `recipientAllowlist.addresses`. The gate denies every op not
listed and every transfer to an address not listed. This app's template agent rule
(`getOrPublishRuleRef('agent')`) is deliberately inert: `transfer` only, to the `__deny_all__`
sentinel, the same shape as `buildDefaultAgentValidatorRules()`. Replace both to give an agent
authority.

| Layer | Members (grep the `.d.ts` for field shapes) |
|---|---|
| Operations (`forToken` / `forAccount` / `forTopic`) | `withOperations({ <op>: { enabled, controller: 'owner' \| 'dao', requiresApproval, limits: { maxPerTransaction, minPerTransaction, dailyLimit, weeklyLimit, monthlyLimit, totalLimit, cooldownSeconds } } })`; on `transfer` also `whitelist` / `blacklist` |
| Every builder | `withInvariants({ maxSupply })`, `withTokenGates`, `withTimeRange`, `withSecurity`, `withController`, `withGovernance`, `withMetadata` |
| Topic | `withSubmit(...)` (incl. `rateLimit`), `withPayloadSchema(ref)` |
| Agent | `withActionTypeRestrictions` (required), `withRecipientAllowlist` (required with `transfer`), `withTradeLimits`, `withApprovedPairs`, `withCooldown`, `withApprovalThreshold`, `withOperationalWindow`, `withAllocationLimits` |
| `Rules.template.*` | `tradingAgent`, `utilityToken`, `daoGovernedToken`, `soulboundNft`, `subscriptionNft`, `membershipNft`, `managedAccount`, `systemTopic`, `appTopic` |

A rule carrying `modules` is refused everywhere. `Rules.atom.*` / `Rules.molecule.*` are
`@deprecated` (they reach a rule only as `modules`). For a launch, publish
`Rules.template.utilityToken(...)` (or `forToken()` with operation limits, `withTokenGates` and
`withTimeRange`), then `entities.createToken` with the returned `ruleRef`.

Rules are **enforcement, not orchestration**: there is no `contribute` verb. The quorum gates entity
operations (a `transfer` outside a time range or over a limit is a 403 `rule_rejected`); contribution
accounting and refunds are your app's job (`db`). Dry-run with
`client.rules.simulate({ rule?, ruleRef?, action, context })` → `{ isValid, reason? }`. Only the
cluster can answer it, so this app's `POST /rules/simulate` is a 503 in open mode. A `schedule`
function trigger can drive time-based phase flips without a cron.

**Error helpers** (root): `SdkHttpError` (`statusCode`, `details`, `isRetryable`),
`isSmartEngineSdkError()`, `toHttpError()`, `isRuleRejected()`, `isAgentFundPending()`,
`isAgentTradeSkipped()`. `BaasError` is thrown by lifecycle paths (`connectToCluster`,
`authenticate`). On the `baas` namespace only: `isAdmittedOperation()`, `OperationPendingError`,
`OperationAbortedError`, `OperationResultInvalidError` (Waited creates, above).

## The NestJS entry point (`@hsuite/smart-engines-sdk/nestjs`)

Exports `SmartEngineModule` (`forRoot(config, isGlobal?, wiring?)`, `forRootAsync(options)`),
`SmartEngineService`, `CustomerSessionGuard`, `AppOwnerGuard`, `AppOwnerOnly`, `Public`,
`CustomerSession`, `extractBearer`, `SdkRequestContextInterceptor`, and the DI tokens
`SMART_ENGINE_CONFIG`, `SDK_BAAS_CLIENT`, `SCOPED_BAAS_CLIENT`, `RULES_CLIENT`, `ENTITIES_CLIENT`.

**This repo does not import `SmartEngineModule`.** The module registers the SDK's
`CustomerSessionGuard` and `AppOwnerGuard` globally; that guard has no open mode, so it would
replace this app's three-state guard (`docs/ai/platform.md`). The module can now opt its customer
guard out (`guards: { customerSession: false }`) and read this app's `@Public()` key
(`publicMetadataKeys: ['isPublic']`), but this app gets everything it needs without it:

- its own `CustomerSessionGuard` stamps `request.customer` and `request.customerToken`;
- it registers `SdkRequestContextInterceptor` itself (it needs only `Reflector`);
- `smart-app/src/services/smart-engine-service.module.ts` provides only `SmartEngineService`
  (`SMART_ENGINE_CONFIG` from `VALIDATOR_URL` / `VALIDATOR_API_KEY`, `testConnection: false` so
  boot never depends on a validator);
- `BaasService.forCustomer` replaces `SCOPED_BAAS_CLIENT`.

`src/__tests__/app-boot.open-mode.spec.ts` pins that the module graph holds the interceptor and this
app's guard, not the module. `SmartEngineService.getClient()` is the validator-direct profile: the
accounts / tokens / transfers modules use it and degrade without `VALIDATOR_URL`; `BaasClient`
features are unaffected.

## Recipes (type-checked against the `.d.ts`)

**A customer's DB rows:**

```ts
const db = this.baas.forCustomer(customerToken).db;
const inserted = await db.insert('notes', { title: 'hello' }); // { document, stateTransition }
const { documents } = await db.find('notes', { title: 'hello' }, { limit: 10 });
documents[0]?.data.title;                                       // your fields live in .data
const proof = await db.getDocumentProof('notes', inserted.document._id);
```

**A customer's two-phase XRPL account** (what `/entities/prepare-account` → `/finalize-account` do):

```ts
const e = this.baas.forCustomer(customerToken).entities;
const prep = requireProduct(
  await e.prepareCreateAccount(
    { chain: 'xrpl', ruleRef },        // every entity binds a published rule
    { sponsorCustomerWrite: true },    // prepare-create is platform-paid
  ),
);                                     // waits for the journaled draft
// prep.prepared[] goes to the customer's wallet, which signs the funding tx.
const created = requireProduct(
  await e.executeCreateAccount({ entityId: prep.entityId, chain: 'xrpl', signedFundingBlob }),
);
```

**The app's own XRPL account, paid by its own key** (`smart-app/src/modules/accounts/accounts.service.ts`):

```ts
import { xrplWalletFundWith } from '@hsuite/smart-engines-sdk';

// Waits for the prepare, funds it, then waits for the execute: two wait budgets.
const created = requireProduct(
  await client.entities.createAccount({
    chain: 'xrpl',
    ruleRef,
    payerAccountId: wallet.classicAddress,
    fundWith: xrplWalletFundWith(wallet),   // wallet: an xrpl.js Wallet
  }),
);
```

**A customer's function:**

```ts
const functions = this.baas.forCustomer(customerToken).functions;
const fn = await functions.deploy({
  name: 'price-feed',
  runtime: 'nodejs20',
  codeType: 'inline',
  code: 'async function handler(input) { return { ok: true }; }',
});
const result = await functions.invoke(fn.functionId, { symbol: 'XRP' });
```

A deploy with no customer must say `appOwned: true` (every customer can read and invoke it) or the
host refuses it; inside a customer request the SDK refuses `appOwned` outright. This app has no
app-owned deploy. A deterministic 4xx from `deploy` (quota, validation) is a real answer: surface it.

**SDK errors in a Nest filter.** The root and `/nestjs` bundles each declare their own
`SdkHttpError`, so match on the name, not `instanceof` (this app's
`smart-app/src/filters/global-exception.filter.ts` does the same check):

```ts
import { isRuleRejected, toHttpError, type SdkHttpError } from '@hsuite/smart-engines-sdk';

const isSdkHttpError = (e: unknown): e is SdkHttpError => e instanceof Error && e.name === 'SdkHttpError';

if (isSdkHttpError(err)) {
  if (isRuleRejected(err)) { /* 403 rule_rejected: err.details */ }
  const mapped = toHttpError(err);
}
```

## Footguns

| Footgun | Correct behavior |
|---|---|
| A call for an end user on the bare client | `forCustomer(token)`. Bare, it runs with the app's tenant-wide authority, or (writes on entities / agents) as the app |
| A principal-tier call (`transfer`, `prepareWithdraw`, `delete`, …) on a `forCustomer` view without `onBehalfOf` | Refused by the SDK. Pass `{ onBehalfOf: token }` per call |
| `onBehalfOf`, or a customer bearer in `headers.Authorization`, on a platform-paid route | 403 (the SDK refuses `onBehalfOf` before sending; the host refuses the raw header). Use the view plus `{ sponsorCustomerWrite: true }` |
| A customer's platform-paid write without `sponsorCustomerWrite` | Refused (403) before sending, also ambiently inside a customer request. `asApp` does not lift it |
| `createToken` / `createAccount` / `createTopic` with neither `platformPaid: true` nor `fundWith` | Refused before any HTTP call. Pick one; never both |
| Single-shot account / token create on XRPL, Hedera, Solana or Stellar, or topic create on Hedera | Refused: the app's or customer's own wallet funds the reserve. Pass `fundWith`, or two-phase `prepareCreate*` → `executeCreate*` |
| `createAgent` / `agents.register` with `primaryChain: 'xrpl'` or `'solana'` (or none) | Refused client-side. `AGENT_SYNC_CHAINS` = polkadot / bitcoin; XRPL agents use `entities.prepareCreateAgent` |
| `entities.delete(id, { onBehalfOf })` | Refused: identity goes in the third argument |
| The SDK default timeout (30 s) on XRPL `execute-create` | This repo sets `timeout: 180_000`. Never blind-retry a create: the first may have landed on-chain, and a retry mints a duplicate |
| Passing `securityMode` on a create | Not a request field: it comes from the bound rule. Read it back from `EntityInfo.securityMode` |
| Function sandbox `fetch` returns a status-only response, so `r.json()` throws | Feature-detect: `typeof r.json === 'function'`, else `r.text`, else `r.body` |
| Per-app function cap: `deploy` 4xx ("maximum 10 functions allowed") | Surface it. `functions.service.ts` rethrows host 4xx and answers a transient failure with 503, never the store in cluster mode |
| Setting `Content-Type` on `storage.upload` | Don't: the SDK leaves it unset so the runtime writes the multipart boundary |
| `err instanceof SdkHttpError` | Fails across bundles. Match `err.name === 'SdkHttpError'` |
| Reading `entityId` / `prepared` straight off a create result | A type error: the result may be an `AdmittedOperation`. Narrow with `baas.isAdmittedOperation` (`requireProduct` here) |
| Treating `OperationPendingError` as a failure and retrying the create | The ceremony is still running and a retry is a second create. Answer "still processing" with the `operationId` |
