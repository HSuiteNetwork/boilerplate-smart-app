# Architecture map — what each file is

The home for the module and file map, the route map and the couplings of both apps. When this doc
and the code disagree, the code wins: fix this doc.

| Category | Meaning |
|---|---|
| `core-scaffold` | Keep in any fork. Removing or "fixing" it breaks the boilerplate. |
| `example` | A working feature kept as a reference (chain-ops). Removable: `docs/ai/slim-down.md`. |
| `infra` | Deploy/build plumbing (Dockerfile, manifest, workspace fences). |
| `config` | Environment and build configuration. |
| `tooling` | Tests, lint, one-off scripts. |

The never-fix list is the invariants in `AGENTS.md`. The mental model (tiers, the guard's three
states, Face A / Face B) is `docs/ai/platform.md`. No agent plane ships here; building one is
`docs/ai/agents.md`.

---

## 1. smart-app (NestJS backend, `:3005`)

Entry: `smart-app/src/main.ts` → `AppModule`. `npm run dev` runs `ts-node src/main.ts`. `PORT`
defaults to `3005` (`src/config/env-validation.ts:29`). Run every backend command from
`smart-app/`: `.env.local` and the runtime dot-JSON files (§1.7) are resolved against the cwd.
There is **no global route prefix**: controller decorators are the full paths. Swagger UI is at
`/api/docs`, mounted in `main.ts`, not a controller.

### 1.1 Route map

Every route is guarded by the global `CustomerSessionGuard` unless marked `@Public`.
`@AppOwnerOnly` routes also require the session of the app's own `XRPL_SEED` wallet.

| Routes | Controller | Auth | Open mode (no credentials) | Category |
|---|---|---|---|---|
| `GET /api/health` | `src/modules/health/health.controller.ts` | `@Public` | works | core-scaffold |
| `GET /api/health/{sdk,detailed,analytics,metrics}` | same | guarded | works | core-scaffold |
| `/baas/db/*`, `/baas/storage/*`, `/baas/messaging/*`, `GET /baas/status` | `src/services/baas.controller.ts` | guarded | in-memory store; `/baas/status` → `{"mode":"memory","appId":null}` | core-scaffold |
| `GET /functions/status` | `src/services/functions.controller.ts` | `@Public` | `{"mode":"memory"}` | core-scaffold |
| `/functions` (deploy, list, `eval`, get, invoke, logs, code, delete, pause, resume) | same | guarded | in-memory store; invoke/eval echo the input, no code runs | core-scaffold |
| `/entities/create-{token,account,topic,agent}`, `GET /entities`, `GET\|DELETE /entities/:entityId` | `src/modules/entities/entities.controller.ts` | guarded | in-memory store | core-scaffold |
| `/entities/prepare-{account,token,topic,agent}`, `/entities/finalize-{account,token,topic,agent}` | same | guarded | 503: no honest local equivalent | core-scaffold |
| `GET /rules/templates` | `src/modules/rules/account-templates.controller.ts` | guarded | published to the in-memory store on first call | core-scaffold |
| `POST /rules/publish` | `src/modules/rules/rules.controller.ts` | `@AppOwnerOnly` | in-memory store | core-scaffold |
| `GET /rules`, `GET /rules/:consensusTimestamp` | same | guarded | in-memory store | core-scaffold |
| `POST /rules/simulate` | same | guarded | 503: only the cluster's evaluator may judge a rule | core-scaffold |
| `/api/accounts/*`, `/api/tokens/*`, `/api/transfers/*` | `src/modules/{accounts,tokens,transfers}/*.controller.ts` | writes `@AppOwnerOnly`, reads guarded | goes validator-direct to `VALIDATOR_URL` (default: the public testnet gateway) with no API key | example (chain-ops) |

In cluster mode an anonymous call to a guarded route is a 401 telling the caller to sign in with `CustomerSessionClient.login` from `@hsuite/smart-engines-sdk/customer-session`. The backend has no
sign-in routes of its own: the dapp signs in against the host. With credentials set but not
authenticated, every guarded route is a 503 (`docs/ai/platform.md`, `docs/ai/testing.md` §6).

### 1.2 Route order (do not reorder)

Express matches routes in registration order, so a literal route must register before a
`:param` catch-all on the same path. There are two live cases:

- **Controller-array order:** `src/modules/rules/rules.module.ts` lists
  `[AccountTemplatesController, RulesController]`, so `GET /rules/templates` beats
  `GET /rules/:consensusTimestamp`. A comment in that file says so.
- **Method order inside one controller:** `src/services/functions.controller.ts` declares
  `@Get('status')` and `@Post('eval')` before the `:functionId` routes.

Module-import order in `src/app.module.ts` is not load-bearing (the file says so at lines 66-69).

### 1.3 Core scaffold

| Module / file | Role | Notes |
|---|---|---|
| `src/main.ts`, `src/app.module.ts` | Bootstrap and module wiring | Imports `SmartEngineServiceModule` (`src/services/smart-engine-service.module.ts`), not the SDK's `SmartEngineModule`: that module registers global guards with no open mode, which would 401 every route. `CUSTOMER_REQUEST_ENHANCERS` registers this app's `CustomerSessionGuard` (`APP_GUARD`) and the SDK's `SdkRequestContextInterceptor` (`APP_INTERCEPTOR`), which forwards the validated customer on every customer-scoped SDK call. The `.env.local` lookup is cwd-relative in practice (`app.module.ts:56-61`). |
| `src/services/smart-engine-service.module.ts` | The SDK's validator-direct `SmartEngineService` | `@Global`. Defaults `VALIDATOR_URL` to the public testnet gateway so a zero-config fork boots. `allowInsecure` follows the URL scheme; `testConnection: false` + `autoReconnect` is a deliberate lazy connect. |
| `src/config/env-validation.ts` | Zod env schema | The XRPL and cluster URL vars are deliberately `.optional()` (AGENTS.md invariants). `APP_TOKEN_FILE` (deployed pods) is read from `process.env` by `BaasClient.fromEnv`, outside this schema. |
| `src/auth/customer-session.guard.ts`, `src/auth/public.decorator.ts` | Global guard + `@Public` | Three states: cluster (bearer required), open (no credentials: everything passes, one-time `OPEN MODE` WARN), credentials configured but not authenticated (503 on every non-`@Public` route). See `docs/ai/platform.md`. |
| `src/auth/app-owner-only.ts` | `@AppOwnerOnly()` + `AppOwnerOnlyGuard` | For writes made with the app's own authority (rule publish, chain-ops writes). Only the `XRPL_SEED` wallet's session passes; anyone else gets 403. Use this one, never the SDK's bare `AppOwnerOnly()`. |
| `src/services/baas.service.ts` | The central facade over the SDK's `BaasClient` | `isRegistered()` is the runtime mode branch; `isOpenMode()` is decided from configuration. `forCustomer(token)` scopes data-plane calls to one customer. `getBaasClient()` exposes sub-clients. `appPaidCreateFunding()` is used only by chain-ops. |
| `src/services/baas-auth.service.ts` | Face A auth lifecycle | Two connect paths. Deployed: `BaasClient.fromEnv` (`APP_TOKEN_FILE` + `SMART_HOST_URL` + `APP_ID`). Local: web3 challenge with `SMART_HOST_URL` + `XRPL_SEED` + `XRPL_ADDRESS`, bound to `SUBSCRIPTION_APP_ID` (required). On failure it retries in the background (15 s, doubling, 5 min cap). `withReauth` refreshes an expired session. Constructs `BaasClient` with `pathPrefix: ''` (AGENTS.md invariants). |
| `src/services/xrpl-hex-signer.ts` | Signer for raw-hex XRPL keys | Used by `baas-auth.service.ts` when `XRPL_SEED` is not a family seed. |
| `src/services/baas-store.service.ts` | In-memory db/storage/messaging store | The zero-credential mode itself, not dead code. |
| `src/services/baas.controller.ts`, `baas.module.ts`, `baas.schemas.ts` | `/baas/*` + its zod schemas | `BaasModule` is `@Global()` (§1.6). |
| `src/services/functions.{service,controller}.ts`, `functions-store.service.ts`, `functions.schemas.ts`, `function-ownership-registry.ts` | `/functions/*` | Deploy/invoke/eval are proxied to the cluster (or served by the in-memory store); the smart-app never runs the code. `DEFAULT_FUNCTION_NAMES` is an empty set. |
| `src/modules/entities/*` | `/entities/*`: single-shot creates, two-phase `prepare-*` → `finalize-*`, ownership registry | `entities-store.service.ts` is the in-memory fallback; `entity-ownership-registry.ts` persists `.entities-ownership.json` (§1.7). |
| `src/modules/rules/rules.{service,controller}.ts`, `rules-store.service.ts`, `rules.dto.ts`, `ledger.util.ts` | `/rules` publish/list/get/simulate | Rule authoring and publishing. |
| `src/modules/rules/account-templates.{ts,service.ts,controller.ts}`, `rule-template-gallery.service.ts` | `GET /rules/templates`: the account-rule template gallery | `account-templates.ts` holds `ACCOUNT_TEMPLATES`. The `RuleTemplateGalleryService` base class publishes once per ledger and persists `.account-templates.<chain>.json` (§1.7). Kept because `AccountsService` depends on it. |
| `src/modules/health/*` | `/api/health*` | Health and mode reporting. The dapp reads `baas.registered`, `baas.appId` and `baas.hostUrl` from `GET /api/health` to decide whether, and where, to sign in. |
| `src/services/metrics-store.{module,service}.ts` | Request-metrics singleton | `@Global()` on purpose (AGENTS.md invariants). |
| `src/filters/*`, `src/interceptors/*`, `src/common/*`, `src/validators/zod-validation.pipe.ts` | Cross-cutting `APP_FILTER` / `APP_INTERCEPTOR`s, DTOs, bearer extraction, Zod pipe | Registered in `app.module.ts`. |

### 1.4 Example plane (chain-ops, removable)

The one working example of authenticated validator-direct SDK calls. Removal recipe:
`docs/ai/slim-down.md`.

| Module | Role | Couplings |
|---|---|---|
| `src/modules/accounts/*` | `/api/accounts`: create and query accounts | `AccountsModule` imports `BaasModule` and `RulesModule`; `accounts.service.ts` imports `AccountTemplatesService`, `ACCOUNT_TEMPLATES` and `parseLedger` from `src/modules/rules/`. Remove accounts before (or without) the gallery, never the reverse. |
| `src/modules/tokens/*` | `/api/tokens`: issue/mint/burn/pause/freeze/KYC/wipe | `TokensModule` imports `BaasModule`. |
| `src/modules/transfers/*` | `/api/transfers`: submit and query transfers | Self-contained. |

These specs exercise chain-ops besides its own `src/__tests__/modules/*.controller.test.ts`:
`src/__tests__/auth/app-owner-only.test.ts`, `src/__tests__/customer-forwarding.wire.spec.ts`,
`src/__tests__/app-boot.credentialed-unauthenticated.spec.ts`.

### 1.5 Infra / config / tooling

| File | Category | Load-bearing fact |
|---|---|---|
| `smart-app/pnpm-workspace.yaml` | infra | `packages: []` is a deliberate workspace fence (AGENTS.md invariants). |
| `smart-app/Dockerfile` + `.dockerignore` | infra | Multi-stage. The runtime stage copies prebuilt `dist/` + `public/` (no TS compile in the image), so build both before a deploy. Runtime `PORT=3200`, unprivileged `node` user. |
| `smart-app/smart-app.manifest.json` | infra | Deploy manifest for `hsuite deploy`; see `docs/ai/cli.md`. |
| `smart-app/env.example` | config | A curated example; the authoritative variable list is `src/config/env-validation.ts`. |
| `smart-app/jest.config.js` | tooling | The `transformIgnorePatterns` whitelist (`xrpl`, `ripple-*` codecs/keypairs, `@xrplf`, `@noble`, `@scure`) plus babel-jest is load-bearing. Symptoms: `docs/ai/testing.md` §1. |
| `smart-app/jest.e2e.config.js` + `test/e2e/*.e2e.spec.ts` + `test/e2e/_harness.ts` | tooling | Live-cluster suites: anchoring, functions, storage, token. |
| `smart-app/src/__tests__/**`, `src/**/__tests__/**` | tooling | Unit specs. Some mock the SDK; others drive the real `BaasClient` against an in-process fake host. |
| `smart-app/src/__tests__/sdk-only-engines-access.spec.ts` | tooling | Cross-app guard. It scans `smart-app/src` and `ionic-dapp/src` and fails on any hand-built engines route or SDK-transport reach. It also requires more than 50 smart-app and more than 30 ionic-dapp non-test files. Details: `docs/ai/testing.md` §1. |
| `smart-app/scripts/fund-treasury.js` | tooling | Treasury-funding probe (`npm run fund-treasury`). Safe to prune with its script entry. |
| `smart-app/eslint.config.js`, `tsconfig*.json` | config | `tsconfig.json` is `strict: false` and excludes every spec, so `npm run build` type-checks `src` only. |

### 1.6 What `BaasModule` exports

`src/services/baas.module.ts` is `@Global()`. It provides `BaasAuthService` (internal) and
exports `BaasService`, `BaasStoreService`, `FunctionsService`, `FunctionsStoreService`.
`RulesModule`, `EntitiesModule`, `HealthModule` and `CustomerSessionModule` rely on the
`@Global()` exports without importing `BaasModule`; `AccountsModule` and `TokensModule` import
it explicitly. A new provider goes in `providers` (and `exports` if other modules need it); a
controller goes in `controllers`.

### 1.7 Runtime-state dot-JSON files (never delete, never commit)

Written to `process.cwd()` (so `smart-app/` when started from there), gitignored, created on
demand:

| File | Written by | Holds |
|---|---|---|
| `.entities-ownership.json` | `src/modules/entities/entity-ownership-registry.ts` | Entity ownership + tombstones |
| `.functions-ownership.json` | `src/services/function-ownership-registry.ts` | Function ownership + tombstones |
| `.account-templates.<chain>.json` (e.g. `.account-templates.xrpl.json`) | `src/modules/rules/rule-template-gallery.service.ts` | Published account-rule ruleRefs, one file per ledger |

`functions.service.ts` and `entities.service.ts` derive the two ownership paths from a
`.agent-templates.json` stem. Nothing writes that stem file; leave the string alone (AGENTS.md
invariants). A missing file is fine (fresh clone).

---

## 2. ionic-dapp (Angular + Ionic frontend, `:8105`)

The frontend is a **shell plus an App Host**, not a set of demo pages. It ships wallet connect,
theming, the `app-navbar`, and an App Host that mounts your app as a hosted **widget**
(`docs/ai/widget-host.md`). Entry: `src/main.ts`, which **refuses to bootstrap** while a
`REPLACE_BEFORE_DEPLOY:*` sentinel remains. `npm start` runs `ng serve --port 8105`.

### 2.1 Route map

`src/app/app-routing.module.ts`: `''` → `TabsPageModule`. Children in
`src/app/tabs/tabs-routing.module.ts`:

| URL | Loads | Role |
|---|---|---|
| `/tabs/home` | `website/` (`WebsiteModule`) | The **Home** tab, a minimal landing. |
| `/tabs/example` | `TutorialHostComponent` (App Host outlet → `TUTORIAL_APP`) | The **Example** tab. Swap `TUTORIAL_APP` for your app. |

Default redirect: `/tabs/home`. There are **no route guards**; widgets gate their own controls on
`inject(WALLET_PORT).accounts().length > 0` (`docs/ai/widget-host.md` "Gating").

### 2.2 Core scaffold

| File / dir | Role | Notes |
|---|---|---|
| `src/main.ts` | Bootstrap + sentinel assert | The `REPLACE_BEFORE_DEPLOY` assert is a deploy-safety gate. |
| `src/app/app.module.ts` | Root wiring | Provides `APP_HOST_BINDING` = `StandaloneAppHostBinding`, `WALLET_PORT` = `StandaloneWalletAdapter`, `WALLET_ENGINE_PROVIDERS`, the `SmartAppAuthInterceptor` (`HTTP_INTERCEPTORS`), and `provideWalletUi({...})` (app id/name, WalletConnect project id, wallet URL, network pinned from `environment.networkId`, Hedera + XRPL ledgers). This is the dual-host seam (`docs/ai/widget-host.md`). |
| `src/app/tabs/*` | Tab shell + child routing | `tabs.page.*` hosts the `app-navbar` and the `<ion-tabs>` outlet; `tabs.page.ts` owns the `tabs` array. The navbar's `[end]` slot holds the transport indicator, `<hsuite-wallet-button>` and the theme button, sized by `--app-navbar-control-*`. `tabs.page.scss` starts `ion-tabs` right under the docked bar via `--shell-bar-h` (it follows the bar's collapse state), so **pages need no top offset of their own**; a full-height page uses `calc(100vh - var(--shell-bar-h))`. |
| `src/app/website/*` | The Home landing (`WebsiteModule` + `home/`) | Minimal page. |
| `src/app/widgets/app-registry.ts` | `HostedApp` registry | Declares `TUTORIAL_APP`. Register your app here. |
| `src/app/widgets/tutorial-host.component.ts` | App Host outlet wrapper | Renders `<hs-app-host-outlet [app]="TUTORIAL_APP">`. |
| `src/app/widgets/tutorial/` | The tutorial widget | Reference template for a new widget; deletable. |
| `src/app/widgets/_skin/` | Shared skin styles for hosted widgets | — |
| `src/app/providers/*` | The wallet seam + customer sign-in | `standalone-app-host.binding.ts`, `wallet-engine.providers.ts` (`AccountSelectionStore` + `SubmissionController` over `WALLET_PORT`), `wallet-{account,state,port-submit}.service.ts`, `connection-network.ts`, `network-preferences.service.ts`, `base64.util.ts`, and `smart-app-auth.{service,interceptor}.ts`. Sign-in: `GET {smartAppUrl}/api/health` (`baas.registered`, `appId`, `hostUrl`), then the SDK's `CustomerSessionClient.login` against `hostUrl`, signed with the wallet's `signMessage`. The bearer is kept in memory and attached to every `smartAppUrl` request; single-flight, retried once on 401. Inject these; don't re-provide. |
| `AppNavbarComponent` (`<hs-app-navbar>`, from `@hsuite/native-connect-widget-shell`, not in this tree) | The dual-host navbar | A dumb component: emits `itemSelect`/`logoClick`; the host routes. An item with `children` opens a dropdown and does not emit `itemSelect`; only leaf items navigate. Top-level items are text-only. Height is `--app-navbar-height`, or `--app-navbar-height-collapsed` below `collapseBelow`. |
| `src/app/components/{background,transport-status-indicator}/` | Shell UI | — |
| `src/app/services/{theme,toast,haptics}.service.ts` (+ `index.ts`) | UI plumbing | There is no `SmartAppService` facade: widgets call the backend with `HttpClient` against `environment.smartAppUrl`. |
| `src/app/testing/connect-angular-stubs.ts` | Spec stubs for the wallet-connect library | Page specs stub templates (`docs/ai/testing.md` §4). |
| `ionic-dapp/package-lock.json` (committed) | Reproducible install | Locks the pinned `@hsuite/native-connect-*` set; install with `npm ci --legacy-peer-deps`. The pins are in `ionic-dapp/package.json` (AGENTS.md invariants). |
| `src/environments/*` | Config | `environment.ts` is what `ng serve` uses: `smartAppUrl` `http://localhost:3005`, `walletUrl`, XRPL testnet, `appId`. `environment.e2e.ts` serves the `e2e` configuration. `environment.prod.example.ts` carries the `REPLACE_BEFORE_DEPLOY:*` sentinels; the `prebuild` npm hook copies it to the gitignored `environment.prod.ts`. `smartAppUrl` is the only backend URL: the browser never calls the cluster. |
| `src/theme/native-connect-tokens/`, `src/global.scss`, `src/theme/variables.scss` | Design tokens | See `docs/ai/customize.md` (Theming). |
| `angular.json`, `karma.conf.js`, `vitest.config.ts`, `tsconfig*.json` | config/tooling | Karma launcher `ChromeHeadlessNoSandbox`; `tsconfig.spec.json` excludes `*.vitest.spec.ts`, which run under `vitest.config.ts` (`docs/ai/testing.md` §3). `tsconfig.json` extends `../tsconfig.base.json`. |
| `ionic-dapp/scripts/check-single-instance.mjs` | tooling | Guards against two copies of `native-connect-angular` in the bundle. |

### 2.3 One backend: `smartAppUrl`

Business calls go to **your smart-app** at `environment.smartAppUrl` (`http://localhost:3005`).
Sign-in is the one call that goes to the host: `SmartAppAuthService`
(`src/app/providers/smart-app-auth.service.ts`) reads `appId` + `hostUrl` from the backend's
`/api/health` and runs the SDK's `CustomerSessionClient.login`
(`@hsuite/smart-engines-sdk/customer-session`) against that host, so the session is minted on the
cluster the backend validates against. `sdk-only-engines-access.spec.ts` fails `npm test` if a
dapp source file names an engines route or imports any other SDK entry. When adding a widget,
extend the backend (`add-feature` skill, `docs/ai/extend.md`).

---

Removing chain-ops: `docs/ai/slim-down.md`. Mounting your app: `docs/ai/widget-host.md` and the
`add-widget` skill.
