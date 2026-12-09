# smart-app — NestJS backend

The backend half of the boilerplate: a NestJS REST API over
[`@hsuite/smart-engines-sdk`](https://www.npmjs.com/package/@hsuite/smart-engines-sdk). It
serves the Smart Engines planes (database, storage, messaging, functions, entities, rules) and a
chain-ops example (accounts / tokens / transfers). Customers sign in against the host, not here;
`/api/health` tells the dapp which host and appId to use.

**Dual-mode is the core property.** With no credentials at all, every plane is served from local
in-memory stores ("open mode": a fully working local API). With cluster credentials and a
subscription, the same code proxies the live cluster ("cluster mode"). Holding credentials that
did not authenticate is neither: every non-public route answers 503 while the app retries. The
three states and why: [`../docs/ai/platform.md`](../docs/ai/platform.md).

## Quick start

```bash
cd smart-app                      # run every backend command from here
npm install --legacy-peer-deps
npm run dev                       # ts-node, http://localhost:3005
curl -s localhost:3005/api/health # "status":"ok"
```

`--legacy-peer-deps` is required: peer-dependency ranges conflict at install time but are fine at
runtime. A zero-credential boot logs a one-time `OPEN MODE: …` WARN; that is by design. Reading
the boot log and the smoke checks: [`../docs/ai/testing.md`](../docs/ai/testing.md) §6.

| Command | What it does |
|---|---|
| `npm run dev` | dev server (ts-node) on :3005 |
| `npm run build` / `npm start` | compile to `dist/` / run the compiled build |
| `npm run build:prod` | clean `dist/` and compile without `.map` or `.d.ts` files, as `hsuite deploy` requires |
| `npm test` | jest unit tests (offline) |
| `npm run test:e2e` | e2e suite against a live cluster (needs creds) |
| `npm run lint` | eslint |

Swagger UI: `http://localhost:3005/api/docs`.

## Configuration

Config is `dotenv` + a Zod schema. `smart-app/.env.local` wins over `smart-app/.env`; both are
found relative to the app (`src/app.module.ts`), whatever directory you start it from. The `hsuite`
CLI, though, writes `.env.local` into **your current directory**, so run it from `smart-app/`. The authoritative variable list is
[`src/config/env-validation.ts`](src/config/env-validation.ts); [`env.example`](env.example) is a
curated starting point. Never commit `.env.local`: `XRPL_SEED` controls the funded wallet.

Going live (wallet, subscription, deploy): [`../docs/ai/cli.md`](../docs/ai/cli.md).

## Routes

The route map, with each route's auth and open-mode behavior, is in
[`../docs/ai/architecture-map.md`](../docs/ai/architecture-map.md) §1.1. Swagger (`/api/docs`)
shows the live surface.

## Deploying

One path: the `hsuite` CLI with [`smart-app.manifest.json`](smart-app.manifest.json). The full
lifecycle is in [`../docs/ai/cli.md`](../docs/ai/cli.md).

## Extending

Golden-path recipes (the dual-mode service pattern, route order, env additions, specs):
[`../docs/ai/extend.md`](../docs/ai/extend.md). What is scaffold and what is example:
[`../docs/ai/architecture-map.md`](../docs/ai/architecture-map.md). Removing chain-ops:
[`../docs/ai/slim-down.md`](../docs/ai/slim-down.md).

## Testing

Test lanes, traps and symptom tables: [`../docs/ai/testing.md`](../docs/ai/testing.md).

## Versions

Don't trust version numbers in prose. Ground truth is `package.json` plus the installed
`node_modules/@hsuite/smart-engines-sdk/{package.json,CHANGELOG.md}`.

---

This README is a human quickstart. The canon for AI agents (and curious humans) is
[`../docs/ai/`](../docs/ai/); when this file conflicts with it, trust the canon.
