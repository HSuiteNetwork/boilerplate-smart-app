---
name: deploy-testnet
description: Use when taking the smart-app onto the HSuite testnet cluster or deploying it — "get it on testnet", "go cluster mode", "deploy this", "ship a new version". Covers wallet → faucet → subscription → build → deploy → verify.
---

# Get the smart-app onto testnet, then deploy it

The facts live in `docs/ai/cli.md`. This is the checklist; read the matching cli.md section when a
step fails. Run every `hsuite` command **from `smart-app/`**.

Remember: **there is no free tier.** The app needs an ACTIVE paid subscription, paid on testnet
with free faucet HST. Without it the cluster answers `401 Invalid subscription`.

## 1. CLI

- [ ] `hsuite --version` is current: `npm view @hsuite/smart-engines-cli version`. If not,
      run `npm install -g @hsuite/smart-engines-cli@latest`.

## 2. Wallet, faucet, subscription (skip what `.env.local` already has)

- [ ] No `smart-app/.env.local` with `XRPL_SEED` → `hsuite init`, then set `PORT=3005` in it.
- [ ] No `SUBSCRIPTION_APP_ID` yet → `hsuite faucet`, then `hsuite subscribe --app-name "<name>"`.
      The app create is a DKG ceremony and can take minutes; don't kill it. If it stops, re-run
      it; it resumes and never pays twice.
- [ ] `SUBSCRIPTION_APP_ID` and `SUBSCRIPTION_NFT_SERIAL` are now in `.env.local`.

Faucet or subscribe failing → the cli.md **Troubleshooting** table.

## 3. Cluster mode, locally

```bash
npm run dev                        # restart after any .env.local change
curl localhost:3005/api/health     # expect "baas":{"registered":true,"appId":"<SUBSCRIPTION_APP_ID>"}
```

- [ ] Boot log ends `Bound to existing smart-app <appId>`, with no `OPEN MODE` warning.
- [ ] `"registered":false` → read the boot log line. It names the cause (`Invalid subscription`,
      missing `SUBSCRIPTION_APP_ID`, …). Don't deploy until this passes.

## 4. Build

```bash
npm run build:prod                 # NOT npm run build: .map/.d.ts make the deploy abort
find dist -name '*.map' -o -name '*.d.ts'   # must print nothing
```

## 5. Manifest

- [ ] `smart-app.manifest.json` keeps the nested `backend` / `frontend` shape (never flatten it).
- [ ] `backend.port` is not `8080`.
- [ ] A retry or a new version gets a **fresh `backend.tag`**. Tags are immutable.
- [ ] The env file you pass holds nothing you don't want in the container (e.g. `HEDERA_*`).
      Every var in it is forwarded.

## 6. Deploy and verify

```bash
hsuite deploy --manifest smart-app.manifest.json --env .env.local
hsuite status --watch              # until RUNNING
```

- [ ] The CLI printed `✓ deployed: https://<appId>.testnet.smart-app.hsuite.network`.
- [ ] `DEPLOYED_APP_ID` is now in `.env.local`; it is written only after a full success.
- [ ] `curl https://<appId>.testnet.smart-app.hsuite.network/api/health` shows `"registered":true`.

Rejected while the image scan is pending, or failed mid-flow → bump the tag and re-run (cli.md
"Retries are by design").
