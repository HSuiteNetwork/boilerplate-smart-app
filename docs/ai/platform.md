# Platform mental model — Smart Engines V3

What this boilerplate sits on, at app-developer altitude. Read this before touching
`smart-app/` or `ionic-dapp/`. For SDK call surfaces see [sdk.md](sdk.md); for the
zero-to-cluster credential flow see [cli.md](cli.md).

> Version rule: this doc names no versions on purpose. The truth about what you have
> installed is `smart-app/package.json` plus the installed package's own
> `node_modules/@hsuite/smart-engines-sdk/CHANGELOG.md`. Never trust version claims in prose.

## 1. What Smart Engines is

Smart Engines V3 is a **multi-chain trustless Backend-as-a-Service** operated by
decentralized clusters of validators. Supported chains (the SDK's `ChainType`):
`hedera`, `xrpl`, `polkadot`, `solana`, `stellar`, `ethereum`, `polygon`, `bitcoin`,
`cardano`. Your app talks to a cluster; the cluster custodies keys, evaluates rules,
signs transactions, and anchors proofs on-chain.

Each cluster runs three tiers:

| Tier | Role | You touch it? |
|---|---|---|
| **smart-validator** | Trust kernel: DKG key ceremonies, TSS threshold signing, quorum rule evaluation | Never directly — its raw API tier is not exposed through the gateway |
| **smart-host** | The BaaS API surface: auth, database, storage, messaging, functions, deployment, agents, rules, entities | Yes — this is what the SDK's `BaasClient` calls |
| **smart-gateway** | Public ingress; routes `/host/*` to the smart-host | Yes, as the public URL (your backend's `SMART_HOST_URL` points here) |

The SDK encodes this fence: `BaasClient` is the app-facing client;
`SmartEngineClient` is validator-direct and only works inside a cluster — pointing it
at a gateway URL 404s every call. This boilerplate uses `BaasClient` only.

One routing consequence you will meet in config: the `pathPrefix` SDK option is
`'/host'` when calling **through the gateway** and `''` for **direct host access**.
This app's backend uses `''` (see `smart-app/src/services/baas-auth.service.ts`).
Do not "fix" it to `'/host'` — that breaks every SDK call with 404s.

## 2. The trust model

The property the whole platform sells: **your app never holds the keys to
cluster-managed entities.** Concretely:

- **Every entity is rule-bound at creation.** Entity-create requests require a
  `ruleRef` pointing at a published rules document. Rules are authored locally
  (`Rules.forToken()`, `Rules.template.*`), published via `baas.rules.publish`, and
  pinned to consensus storage.
- **Every action is quorum-checked, then threshold-signed.** Mint, burn, transfer,
  trade, withdraw — the validator quorum evaluates the bound rules first and only
  then produces a TSS signature. No single validator (and never your app) can sign
  alone.
- **A rule denial is an HTTP `403` with `details.error: "rule_rejected"`** (plus a
  `reason` and the failing `ruleAtoms`) — never signed bytes. The SDK ships
  `isRuleRejected(err)` to detect it.
- **Database writes return Merkle proofs (cluster mode).** Against a registered
  cluster, every `baas.db` write returns a state-transition proof (`merkleProof`,
  `stateRoot`) anchored on-chain, verifiable without re-reading the DB. In open mode
  the in-memory store returns `anchored:false` and no proof — there is no cluster to
  anchor against (that is the honest zero-cred trade-off, not a bug).
- **Functions are signed and attested.** Code is signed before deploy
  (`baas.functions.signCode`), runs in isolated sandboxes across the quorum, and
  results require TSS consensus before they are signed.

DKG/TSS in one app-dev paragraph: the validators jointly generate keys via
**Distributed Key Generation** — each entity (including your app itself) gets an
on-chain identity whose private key exists only as shares spread across the quorum.
**Threshold Signature Scheme** signing means a quorum of validators must cooperate to
produce one valid signature. What you see as an app developer: you receive either
*unsigned* transaction bytes to sign with a wallet you do control, or *cluster-signed*
results — never raw key material.

## 3. What a smart-app is

A **smart-app** is *your* backend (here: `smart-app/`, a NestJS service) registered on
a cluster. Its identity is an **appId**: the DKG entityId that `hsuite subscribe` creates and
writes to `.env.local` as `SUBSCRIPTION_APP_ID`. The cluster never allocates an app any other
way, and it serves an app only while its paid subscription is `ACTIVE`. There is no free tier
(`docs/ai/cli.md`).

Two independent auth sessions exist, and the code comments name them:

- **Face A — smart-app → cluster.** XRPL Web3 challenge-response. At boot, the app signs the
  host's challenge with its XRPL wallet (`createXrplWeb3Signer(seed)` from the SDK, driven by
  `client.authenticate()`) and gets a session token. The token has a finite TTL;
  `BaasAuthService.withReauth` re-runs the challenge on expiry. The host refuses this login with
  `401 Invalid subscription` unless the appId's subscription is ACTIVE. XRPL is the chain for app
  identity; other chain credentials are business-logic-only.
- **Face B — customer → smart-app.** End users hold their own wallets. The dapp reads `appId`
  and `hostUrl` from the backend's `GET /api/health`, then signs the customer in **against that
  host** with the SDK's `CustomerSessionClient.login` (`@hsuite/smart-engines-sdk/customer-session`:
  challenge → the wallet signs → verify) and gets a short-lived bearer for this app
  (`ionic-dapp/src/app/providers/smart-app-auth.service.ts`). `CustomerSessionGuard`
  (`smart-app/src/auth/`) validates the bearer against the cluster (`customerSession.validate`)
  on every non-`@Public()` route, and refuses one minted for another app.

Sign-in is the only call the browser makes to the host. Everything else goes to your smart-app
(`environment.smartAppUrl`, default `http://localhost:3005`). The dapp's `SmartAppAuthInterceptor`
signs the user in on the first call and attaches the bearer to every request to `smartAppUrl`
(`docs/ai/widget-host.md`).

## 4. Dual-mode: the boilerplate's core property

The smart-app is in one of three states, decided by its env vars and by whether boot auth
succeeded (`smart-app/src/auth/customer-session.guard.ts`). `env-validation.ts` deliberately
makes every cluster var optional; don't add `.min(1)` back.

| | **Open mode** | **Cluster mode** | **Credentials set, not authenticated** |
|---|---|---|---|
| When | No credentials at all | `SMART_HOST_URL` + `XRPL_ADDRESS` + `XRPL_SEED` + `SUBSCRIPTION_APP_ID` set and Face A login succeeded (a deployed pod uses the platform's token file, `APP_TOKEN_FILE`, instead) | Credentials set but no `SUBSCRIPTION_APP_ID`, or login failed (e.g. `Invalid subscription`, host down), or only `VALIDATOR_API_KEY` |
| Data planes (db / storage / messaging / functions / entities) | In-memory stores (`BaasStoreService`, …): full round-trips, lost on restart | The cluster, through the SDK | — |
| On-chain routes (`/entities/prepare-*`, `/entities/finalize-*`) | **Honest `503`**: the app won't fabricate a transaction | Real prepared transactions | — |
| Auth | **None.** The routes touch only local stores, so there is nothing to protect. A one-time `OPEN MODE: no credentials configured …` WARN is logged | A customer bearer on every non-`@Public()` route; a missing one is a 401 naming `CustomerSessionClient.login` | Every non-`@Public()` route answers **503**. The boot log shows `NOT AUTHENTICATED` / `BaaS init failed … Retry n`, and the app retries in the background |
| Check it | `GET /baas/status` → `{"mode":"memory","appId":null}` | `GET /api/health` → `"baas":{"registered":true,…}`; anonymous `/baas/status` → 401 | `GET /api/health` → `"registered":false`; other routes 503 |

The third state is **not** open mode. An app that holds credentials but can't verify its callers
must never serve them from a shared in-memory store, so it refuses instead.

Things an AI must NOT "fix" here:

1. **The in-memory stores are the product, not dead code.** They are what makes a
   fresh fork runnable with zero credentials.
2. **The open-mode WARN and no-auth routes are intentional.** Open mode is a purely
   local in-memory sandbox: the engines are never contacted (they always require a
   registered, ACTIVE-subscribed, authenticated app), so there is no engine state,
   no custodied keys, and no other user's data to protect. With nothing to guard and
   no cluster bridge to validate bearers against, the guard lets requests through and
   says so loudly. Don't bolt on a local auth scheme.
3. **The 503s are honest, not missing features.** An in-memory store cannot produce a
   real prepared funding transaction; returning fakes is the bug this design removes.
4. **Mode is a runtime branch, not a build flag.** Services check
   `BaasService.isRegistered()` per call. If cluster login fails at boot, the app doesn't crash
   and doesn't fall back to open mode: it answers 503 and keeps retrying.

Path from open to cluster mode: `hsuite init` (wallet) → `hsuite faucet` (free testnet HST) →
`hsuite subscribe` (pays the subscription, writes `SUBSCRIPTION_APP_ID`) → restart → check
`/api/health`. Every step is in [cli.md](cli.md).

## 5. Vocabulary

| Term | What it is |
|---|---|
| **Entity** | A cluster-custodied on-chain object: `account`, `token`, `topic`, or `agent`. Created bound to a `ruleRef`; its keys live in the validator DKG, not with you |
| **Two-phase create** | For end-user-funded XRPL entities: `prepare` returns an *unsigned* funding transaction (`transactionBytes`), the user's wallet signs it, then `execute`/finalize submits and completes the per-entity DKG setup. The smart-app exposes this as `POST /entities/prepare-*` → `POST /entities/finalize-*` |
| **Rules / securityMode** | Published `ValidatorRules` documents the quorum enforces. Rule authoring sets a security mode of `partial` or `full` (`Rules.forToken().withSecurity(...)`); reads may report `none` when no mode is configured. `partial` = the owner's wallet signature is required *alongside* the validator's; `full` = the cluster produces the complete signature server-side and the owner must never be asked to sign |
| **`requiredSignatures > 0`** | The **only** authoritative co-sign signal, returned by the host on prepared value-moving transactions. `> 0` → owner signs locally, then the cluster co-signs (partial). `0` → the returned blob is already fully signed (full); signing it again is rejected by the chain library. Branch on this, never on a locally-derived securityMode label — asking the wallet to re-sign an already-full blob is rejected by the chain. |
| **Agent** | An autonomous worker entity — "a wallet with a rulebook" — with its own DKG wallet, treasury, and bound rules: the brain can propose anything, but signing is gated by published rules, so a rule-denied action is a `403 rule_rejected`, never signed bytes. Lifecycle via the SDK `AgentsClient` (`baas.agents`: register → fund → trade/withdraw/execute → pause/resume/revoke), called with the owning customer's identity (`docs/ai/sdk.md` "Identity forwarding"). This boilerplate **doesn't bundle** an agent app — `docs/ai/agents.md` + the `add-agent` skill are the how-to. `agents.register` serves only the SDK's `AGENT_SYNC_CHAINS` (polkadot, bitcoin, solana); an XRPL agent is created through the entities plane's two-phase create (`/entities/prepare-agent` → `/entities/finalize-agent`) and is owned by the customer |
| **Function** | Serverless code: sign (`signCode`) → `deploy` → `invoke`/`eval`. Sandboxed across the quorum; results TSS-attested |
| **appId** | Your smart-app's DKG entityId — its identity for every cluster call |
| **ruleRef** | Pointer to a published rules document; required on every entity create |

## 6. One request, end-to-end

How the pieces compose — an end-user creating a rule-bound XRPL account in cluster
mode:

1. The user connects a wallet in `ionic-dapp`. On the first call to the smart-app, the dapp
   signs them in against the host the backend reports in `/api/health`
   (`CustomerSessionClient.login`) and gets a customer bearer.
2. The frontend calls the smart-app (`smartAppUrl`) with that bearer;
   `CustomerSessionGuard` validates it via `customerSession.validate`.
3. The smart-app (already Face A-authenticated as its appId) serves
   `POST /entities/prepare-account` with `baas.forCustomer(token).entities.prepareCreateAccount`,
   so the cluster records the customer as the entity's owner.
   The validator quorum prepares the entity and returns an **unsigned** funding
   transaction plus the new entity's address and reserve requirement.
4. The user's wallet signs the funding transaction — the only signature your side
   ever produces, over funds the user actually owns.
5. `POST /entities/finalize-account` submits the signed blob; the cluster completes
   the per-entity DKG setup on-chain. The entity now exists, bound to its `ruleRef`,
   keys custodied by the quorum.
6. Every later action on it (withdraw, transfer, …) is rule-evaluated by the quorum;
   allowed → TSS-signed (owner co-signing first when `requiredSignatures > 0`),
   denied → `403 rule_rejected`.

In open mode the same UI works down to step 2 (no auth enforced — the local sandbox
never contacts the engines, so there is no engine state to protect), and step 3
returns the honest `503` instead.

## 7. Related docs

- [sdk.md](sdk.md) — `BaasClient` sub-clients, identity/header rules, footguns
- [cli.md](cli.md) — `hsuite init` → `subscribe` → `deploy` lifecycle
- [architecture-map.md](architecture-map.md) — what's scaffold vs demo, module by module
- [extend.md](extend.md) — adding endpoints/pages the dual-mode way
- [testing.md](testing.md) — jest/karma runbooks and traps
