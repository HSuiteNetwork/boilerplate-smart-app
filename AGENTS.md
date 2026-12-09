# AGENTS.md — start here (any AI agent, and humans too)

This is the single entry point for AI coding agents (Claude Code, Cursor, Copilot, Codex, aider, …).
`CLAUDE.md` imports this file. Humans can start with `README.md`, which says the same in fewer words.

## What this repo is

A fork-and-go boilerplate for building a **smart-app** on HSuite **Smart Engines**: a multi-chain,
trustless Backend-as-a-Service run by validator clusters. The validators hold keys as DKG shares,
enforce published rules before they threshold-sign, and Merkle-prove database writes.

| App | Stack | Port | Role |
|---|---|---|---|
| `smart-app/` | NestJS | 3005 | Your backend. Every call to the cluster goes through `@hsuite/smart-engines-sdk` |
| `ionic-dapp/` | Angular + Ionic | 8105 | Frontend shell: wallet connect plus an App Host that mounts your app as a widget |

There is no demo content to strip. The dapp's one tab is a tutorial that shows how to mount your
own app (`docs/ai/widget-host.md`).

## Run it locally (no credentials, no account)

```bash
cd smart-app  && npm install --legacy-peer-deps && npm run dev    # http://localhost:3005, Swagger at /api/docs
cd ionic-dapp && npm ci --legacy-peer-deps && npm start           # http://localhost:8105
```

With no credentials the backend runs in **open mode**: every data plane is served from local
in-memory stores, no route needs auth, and routes that need a real on-chain transaction
(`/entities/prepare-*`, `/entities/finalize-*`) answer an honest `503`. The boot log
prints a one-time `OPEN MODE: no credentials configured …` warning. **That is by design. Don't
"fix" it.** Check with `curl localhost:3005/baas/status` → `{"mode":"memory","appId":null}`.

## Go live on the testnet cluster

Same code, real cluster. You need a wallet, a free faucet drip and a paid subscription:

```bash
cd smart-app
hsuite init        # XRPL wallet + testnet XRP → .env.local (then set PORT=3005)
hsuite faucet      # free testnet HST
hsuite subscribe   # builder tier, paid in that HST → SUBSCRIPTION_APP_ID
npm run dev        # cluster mode: curl localhost:3005/api/health → "registered":true
```

**There is no free tier.** The cluster refuses an app without an active, paid subscription
(`401 Invalid subscription`). On testnet the payment is free faucet HST. Everything about this
path is in **`docs/ai/cli.md`**: costs, each step, deploying, and a troubleshooting table.

## Invariants — never "fix" these

Each one looks wrong at first glance, and each one is deliberate.

1. **SDK `pathPrefix` stays `''`** (`smart-app/src/services/baas-auth.service.ts`). `'/host'` is
   for gateway-fronted clients and 404s every call here.
2. **The in-memory stores are the product, not dead code** (`baas-store.service.ts`,
   `functions-store.service.ts`, `rules-store.service.ts`, the entities store). They are open mode.
3. **Declaration order is route precedence.** Literal routes register before `:param` catch-alls,
   both in a module's `controllers` array (e.g. `rules.module.ts` lists
   `AccountTemplatesController` before `RulesController`) and in method order inside a controller
   (`functions.controller.ts`: `status` and `eval` before `:functionId`). Never sort them.
4. **`smart-app/pnpm-workspace.yaml` with `packages: []` is deliberate.** It stops pnpm walking up
   into a parent workspace and resolving a stale SDK.
5. **SDK-only.** No source file in `smart-app/src` or `ionic-dapp/src` builds an engines route by
   hand (`/api/v3/…`, `/api/agents/…`, …) or reaches into the SDK's transport, and the dapp
   imports only the SDK's `/customer-session` entry (it signs the customer in with it).
   `smart-app/src/__tests__/sdk-only-engines-access.spec.ts` fails `npm test` if one does. Missing
   SDK method → raise it upstream; don't bypass.
6. **The customer token is opaque: never decode it.** Forward it with `baas.forCustomer(token)`,
   which sends the right identity per route. Add `{ onBehalfOf: token }` only on the principal-tier
   entity routes (transfer, withdraw, mint, burn, compliance, trustline, delete, restore). Details:
   `docs/ai/sdk.md`.
7. **Hidden dot-JSON files in `smart-app/` are gitignored runtime state, not config**:
   `.entities-ownership.json`, `.functions-ownership.json`, `.account-templates.<chain>.json`.
   Deleting them loses ownership records. The `.agent-templates.json` string in
   `functions.service.ts` and `entities.service.ts` is only a directory anchor; leave it.
8. **Cluster env vars are `.optional()` in the Zod schema** (`smart-app/src/config/env-validation.ts`).
   Zero-credential boot is a feature; don't add `.min(1)`.
9. **`MetricsStoreService` stays a `@Global()` root singleton.** Re-providing it per module splits
   the metrics.
10. **Frontend `@hsuite/native-connect-*` move together.** `-sdk` / `-angular` / `-client` /
    `-types` / `-ui` are pinned to exact `3.0.1`; `-widget-shell` is `^0.4.1` and
    `-wallet-adapters` is `^0.4.0`, held at 0.4.1 and 0.4.0 by the committed `package-lock.json`. They
    depend on each other, so bumping one alone installs a second copy. Install with
    `npm ci --legacy-peer-deps`; don't loosen pins or delete the lockfile.
11. **The App Host renders through `<hs-app-host-outlet>`, and wallet capabilities are
    root-provided.** Mount widgets via `app-registry.ts` + a host component. Inject `WALLET_PORT`,
    `AccountSelectionStore` and `SubmissionController` (the audited submit path), and never
    re-provide them. That is what lets one widget run here and inside the HSuite wallet
    (`docs/ai/widget-host.md`).

## Docs index — `docs/ai/`

| You are about to… | Read |
|---|---|
| Make this repo your app (what to change, what to keep) | `docs/ai/customize.md` |
| Understand the platform (tiers, trust, the three auth states, vocabulary) | `docs/ai/platform.md` |
| Get a wallet, faucet, subscription; deploy (`hsuite` CLI) | `docs/ai/cli.md` |
| Write an SDK call (identity tiers, platform-paid writes, footguns) | `docs/ai/sdk.md` |
| Add a backend endpoint or module | `docs/ai/extend.md` |
| Build a Smart-Agent ("a wallet with a rulebook") | `docs/ai/agents.md` |
| Mount your app, add a tab, call your backend from a widget | `docs/ai/widget-host.md` |
| Ship your app into the HSuite wallet | `docs/ai/wallet-handoff.md` |
| Find what a file or route is | `docs/ai/architecture-map.md` |
| Remove the chain-ops plane | `docs/ai/slim-down.md` |
| Run tests, or decode a failure | `docs/ai/testing.md` |

Claude Code users also get step-by-step checklists in `.claude/skills/` (listed in `CLAUDE.md`).

## Rules of evidence

- **No versions in prose.** Ground truth is each app's `package.json` and the installed package's
  `CHANGELOG.md` and `dist/index.d.ts`. Grep the `.d.ts` before writing an SDK call you haven't seen
  used here.
- **Code beats docs; `docs/ai/` beats the READMEs.** If a doc is wrong, fix the doc in the same
  change.
- **Verify, don't assume.** Dapp unit specs stub page templates, so DOM regressions don't show in
  `ng test`. Check the running app (`docs/ai/testing.md`).

## Good first prompts

> Read `AGENTS.md`, then tell me which mode the backend will boot in on my machine and how to check.

> Read `docs/ai/cli.md`, then walk me from zero to cluster mode on testnet and verify with `/api/health`.

> Read `docs/ai/extend.md`, then add a `/baas/notes` endpoint that works in both modes, with a spec.

> Read `docs/ai/widget-host.md`, then add a tab that shows my connected XRPL account's balance.
