# HSuite Smart Engines Boilerplate

A fork-and-go starting point for building a **smart-app** on HSuite **Smart Engines**: a
multi-chain, trustless Backend-as-a-Service where validator clusters hold keys as DKG shares,
enforce published rules on every action, and Merkle-prove every database write.

Two apps:
- **`smart-app/`**: a NestJS backend that talks to the cluster only through `@hsuite/smart-engines-sdk`.
- **`ionic-dapp/`**: an Angular/Ionic frontend shell with wallet connect, theming, and an App Host. Its
  one tab is a tutorial showing how to mount your own app as a widget.

The core property is **dual-mode**. With no credentials the backend runs in *open mode* on local
in-memory stores, so everything works out of the box. Add testnet credentials and the same code
talks to a live cluster.

```
┌──────────────────┐  HTTP   ┌─────────────────────┐   SDK    ┌───────────────────────┐
│ ionic-dapp :8105 │ ──────▶ │ smart-app :3005     │ ───────▶ │ Smart Engines testnet │
│ Angular + Ionic  │         │ NestJS              │          │ cluster — or, with no │
│ wallet connect   │         │ cluster ⇄ in-memory │          │ creds: in-memory mode │
└──────────────────┘         └─────────────────────┘          └───────────────────────┘
```

## 1. Run it locally (no credentials needed)

```bash
# Backend
cd smart-app
npm install --legacy-peer-deps
npm run dev                      # http://localhost:3005, Swagger at /api/docs

# Frontend (second terminal)
cd ionic-dapp
npm ci --legacy-peer-deps
npm start                        # http://localhost:8105
```

- The backend logs a one-time `OPEN MODE: no credentials configured …` warning. That is expected.
- Check: `curl localhost:3005/baas/status` → `{"mode":"memory","appId":null}`.
- `--legacy-peer-deps` is needed in both apps. Use `npm ci` in `ionic-dapp/`: its committed lockfile
  holds the `@hsuite/native-connect-*` versions together.

## 2. Go live on the testnet cluster

**There is no free tier.** Every smart-app needs a paid subscription. On testnet you pay for it with
free testnet tokens:

| You need | For | Get it with |
|---|---|---|
| An XRPL testnet wallet + testnet XRP | The app's identity, plus XRPL fees | `hsuite init` |
| Testnet HST (HSUITE) | The subscription deposit (builder tier) | `hsuite faucet` (one drip per wallet per day) |
| A subscription | Lets the cluster accept your app | `hsuite subscribe` |

```bash
npm install -g @hsuite/smart-engines-cli@latest
cd smart-app
hsuite init                            # wallet + testnet XRP → .env.local
                                       # then set PORT=3005 in .env.local (init writes 3000)
hsuite faucet                          # free testnet HST
hsuite subscribe --app-name "My App"   # builder tier, paid in HST → writes SUBSCRIPTION_APP_ID
npm run dev                            # restart: now in cluster mode
curl localhost:3005/api/health         # → "baas":{"registered":true,"appId":"..."}
```

Getting `401 Invalid subscription`? `subscribe` didn't finish. Re-run it; it resumes safely. Each
step, costs, deploying, and a full troubleshooting table: [`docs/ai/cli.md`](docs/ai/cli.md).

## 3. Make it yours

Start with [`docs/ai/customize.md`](docs/ai/customize.md): what to change, what to keep, and how.

| Doc | What's in it |
|---|---|
| [`customize.md`](docs/ai/customize.md) | Make it yours: what to change and what to keep |
| [`platform.md`](docs/ai/platform.md) | How Smart Engines works: tiers, trust model, auth, dual-mode, vocabulary |
| [`cli.md`](docs/ai/cli.md) | Wallet → faucet → subscribe → deploy, plus troubleshooting |
| [`sdk.md`](docs/ai/sdk.md) | SDK reference: clients, identity tiers, platform-paid writes, footguns |
| [`extend.md`](docs/ai/extend.md) | Adding a backend endpoint or module |
| [`agents.md`](docs/ai/agents.md) | Building a Smart-Agent ("a wallet with a rulebook") |
| [`widget-host.md`](docs/ai/widget-host.md) | Mounting your app in the dapp, and calling your backend |
| [`wallet-handoff.md`](docs/ai/wallet-handoff.md) | Shipping your app into the HSuite wallet |
| [`architecture-map.md`](docs/ai/architecture-map.md) | What every module, route and file is |
| [`slim-down.md`](docs/ai/slim-down.md) | Removing the chain-ops plane |
| [`testing.md`](docs/ai/testing.md) | Test commands and symptom → fix tables |

AI agents start at [`AGENTS.md`](AGENTS.md). Claude Code reads [`CLAUDE.md`](CLAUDE.md), which
imports it and lists the guided checklists in `.claude/skills/`.

Rules the docs follow: no version numbers in prose (`package.json` and each package's CHANGELOG
are the truth), and when a doc and the code disagree, the code wins.

## License

MIT + NO CLAUDE (MITNC-1.0), see [`LICENSE`](LICENSE). This covers the boilerplate itself (`smart-app/` and
`ionic-dapp/`). Dependencies keep their own licenses: `@hsuite/smart-engines-sdk` is MIT, and the
`@hsuite/native-connect-*` packages the frontend uses are published on npm as
**PolyForm-Noncommercial-1.0.0**. Check their current license on npm before you ship a commercial
app, and contact [HSuite](https://hsuite.finance) for commercial terms.
