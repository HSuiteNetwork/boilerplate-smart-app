# Going live — wallet, faucet, subscription, deploy (`hsuite` CLI)

This page takes the repo from **open mode** (runs locally, in memory, no credentials) to
**cluster mode** on the live testnet, and then to a **deployed** app. It is the only place these
steps are documented; the other docs link here.

```bash
npm install -g @hsuite/smart-engines-cli@latest
hsuite --version            # this page was verified against 3.1.0 on 2026-11-09
```

The installed CLI is the ground truth. Run `hsuite <command> --help` before relying on a flag.

## Read this first: what testnet costs

- **There is no free tier, on testnet or anywhere.** Every smart-app needs a paid, NFT-backed
  subscription. Without one, the cluster refuses the app's login with `401 Invalid subscription`.
- **On testnet you pay with free testnet tokens.** Two different faucets give you two different
  tokens, and you need both:

| Token | What it pays for | How you get it |
|---|---|---|
| testnet **XRP** | The wallet's XRPL reserve and fees (trustline, NFT accept) | `hsuite init` (public XRPL testnet faucet) |
| testnet **HST** (HSUITE) | The subscription deposit | `hsuite faucet` (HSuite faucet, one drip per wallet per UTC day) |

- Funding a wallet with XRP does **not** subscribe it. You need XRP for the wallet **and** HST paid
  to a subscription.
- Tiers (USD per month): `builder` $49 (default), `growth` $199, `scale` $999, `enterprise` $2,500.
  The deposit is the USD price converted to HST at the network's rate; `hsuite subscribe` prints
  the exact amount before it pays.
- Your app runs on as many clusters as its subscription pays for: `--clusters <n>`, 2 by default and
  at least 2. The plan price is for 2 clusters; each one more adds 50% (`builder`: $49 at 2, $73.50
  at 3). Testnet has 3. Choose it when you subscribe: a paid subscription keeps its number, and the
  manifest has no field for it.
- The faucet's daily drip is sized to cover the **builder** deposit with margin. Growth and up
  need several days of drips. Paying in XRP (`--pay-with xrp`) is switched off on testnet.

## The whole path

Run every `hsuite` command **from `smart-app/`**. `--env` (default `.env.local`) and
`--manifest` resolve against your current directory, and the backend reads
`smart-app/.env.local`, so that's where the file must end up.

```bash
cd smart-app
hsuite init                               # 1. new XRPL wallet + testnet XRP → .env.local
#                                           then set PORT=3005 in .env.local (init writes 3000)
hsuite faucet                             # 2. free testnet HST to that wallet
hsuite subscribe --app-name "My App"      # 3. builder tier: create app → pay HST → mint NFT → SUBSCRIPTION_APP_ID
npm run dev                               # 4. the backend now runs in cluster mode
curl localhost:3005/api/health            #    expect "baas":{"registered":true,"appId":"..."}
npm run build:prod                        # 5. deploy
hsuite deploy --manifest smart-app.manifest.json --env .env.local
hsuite status --watch
```

## Step 1 — `hsuite init`

1. Generates a fresh XRPL keypair.
2. Funds it with testnet XRP from the public XRPL testnet faucet (`--no-fund` skips this).
3. Writes `.env.local`: the wallet (`XRPL_ADDRESS`, `XRPL_PUBLIC_KEY`, `XRPL_SEED`,
   `XRPL_NETWORK`), the cluster (`HSUITE_NETWORK`, `VALIDATOR_URL`, `SMART_HOST_URL`, both
   `https://gateway.testnet.hsuite.network`) and app defaults.

Then fix two things in `.env.local`:

- **`PORT=3005`.** init writes `PORT=3000`, but the dapp expects the backend on `:3005`
  (`ionic-dapp/src/environments/environment.ts`).
- `APP_NAME` / `APP_DESCRIPTION` hold showcase placeholders; rename them if you like.
  `APP_ID` gets overwritten by `subscribe`.

Notes:
- `.env.local` holds the wallet seed. **Never commit it** (it is gitignored).
- init refuses to overwrite an `.env.local` that already has a real `XRPL_SEED`; `--force`
  overwrites it deliberately.
- If the XRPL faucet rate-limits you, init writes nothing. Wait ~30 s and re-run.

## Step 2 — `hsuite faucet`

```bash
hsuite faucet          # prints amount, txHash and remaining
```

- Pays testnet **HST** (an XRPL token) to the wallet in `.env.local`. It pays no XRP.
- If the wallet has no HST trustline yet, the CLI sets one first and retries. That costs a little
  testnet XRP, which step 1 provided.
- **One drip per wallet per UTC day.** A second call answers `rate_limited` with
  `retryAfterSeconds` (until UTC midnight).
- Testnet only. Mainnet has no faucet.

## Step 3 — `hsuite subscribe`

```bash
hsuite subscribe --app-name "My App"        # default --tier builder
```

What it does, in order:

1. Logs in with the wallet from `.env.local` (XRPL challenge-response).
2. Creates the app on the cluster. This runs a DKG ceremony and **can take a few minutes**; the
   CLI holds the request open, so don't kill it. The new entity id **is** your appId, and the CLI
   writes `SUBSCRIPTION_APP_ID` and `APP_ID` as soon as it exists.
3. Pays the deposit in HST from your wallet to the subscription's own deposit account
   (autopay; `--no-autopay` prints the instructions instead).
4. Waits for the deposit to confirm, mints the subscription NFT, and accepts it into your wallet.
5. Writes `SUBSCRIPTION_NFT_SERIAL`. The app is now `ACTIVE`.

- **It is safe to re-run.** If it stops part-way, run it again: it resumes the saved app and never
  pays twice for a credited deposit.
- It also writes bookkeeping keys (`SUBSCRIPTION_PENDING_*`, `SUBSCRIPTION_DEPOSIT_INTENTS`) and
  a lock file next to the env file. Leave them alone.
- Until the NFT mints, the app is `PENDING_SUBSCRIPTION` and its login fails with
  `Invalid subscription`. An unpaid deposit expires after 24 h.

## Step 4 — run in cluster mode and verify

```bash
npm run dev                                   # from smart-app/
curl localhost:3005/api/health                # → "baas":{"registered":true,"appId":"<your appId>"}
```

- The boot log shows `BaaS auth step 1/3 … 3/3`, then `Bound to existing smart-app <appId>`,
  and **no** `OPEN MODE` warning.
- `/api/health` is public. In cluster mode every other route needs a customer bearer, so an
  anonymous `curl localhost:3005/baas/status` answering **401** also proves cluster mode.
  The dapp signs its user in automatically (`docs/ai/platform.md`, Face B).
- **Between steps 1 and 3** the backend holds credentials but no app, so it is **not** open mode:
  every non-public route answers 503 and the log says to run `hsuite subscribe`. Finish step 3, or
  move `.env.local` aside to get open mode back.

## Step 5 — deploy

**Build first, with `build:prod`.** The `Dockerfile` copies a prebuilt `dist/` (there is no
compile inside the image), and the CLI's image-hygiene gate aborts the deploy if `dist/`
contains `.map`, `.d.ts` or `.tsbuildinfo` files, which `npm run build` emits.

```bash
cd smart-app
npm run build:prod                                                    # → dist/
hsuite deploy --manifest smart-app.manifest.json --env .env.local
hsuite status --watch                                                 # until RUNNING
```

- The CLI builds the frontend (the manifest's `frontend.build` hook), then builds, attests (signed
  with your XRPL key), pushes and fans out the image itself. It needs Docker with buildx.
- On success it prints the URL, `https://<appId>.testnet.smart-app.hsuite.network`, and writes
  `DEPLOYED_APP_ID` to the env file. No `DEPLOYED_APP_ID` means the deploy did not finish.

### What the container gets

`--env .env.local` both authenticates the deploy **and** fills the deployed container's
environment. Every other non-empty var is forwarded (encrypted at rest). You don't copy secrets
into the manifest.

- **Not forwarded:** `DEV_MODE`, `ALLOW_INSECURE`, `SMART_HOST_URL`, `VALIDATOR_URL`,
  `GATEWAY_URL` and `SUBSCRIPTION_PENDING_*`. The platform injects its own internal URLs and
  mounts the app token as the file at `APP_TOKEN_FILE`.
- **`manifest.backend.env`** is for non-secret overrides (ports, flags). It wins over `.env.local`.
- **The owner's key never ships.** `XRPL_SEED`, `XRPL_PRIVATE_KEY` and `HSUITE_SIGNER` are withheld
  from the container, and a manifest whose `backend.env` sets one of them is refused. The deployed
  backend authenticates with the app token in that file, which the platform refreshes (data plane only); owner
  operations stay on your machine. There is no open-mode deploy (`--allow-open-mode` is gone).
- **Anything else in the file ships too.** Remove `HEDERA_*` (used only by the local e2e
  harness) or deploy with a separate env file.

### Manifest rules

`smart-app.manifest.json` uses the CLI's one canonical shape: a nested `backend` (required) and
`frontend` (optional). If the CLI rejects it, upgrade the CLI; don't flatten the manifest.

- `name`, `services[]`, `backend.port` and `backend.tag` are required.
- `backend.port` can't be `8080` (reserved for the edge sidecar).
- `frontend` needs `dir` or `bundlePath`.
- `degree` is not a field any more. It never had an effect, and the CLI (5.1.0 or later) warns when it
  is there: delete it.
- `backend.egress[]` lists bare hosts (`{ "host": "api.example.com", "port": 443 }`), at most 50.

### Retries are by design

| What happens | What to do |
|---|---|
| A pushed tag can never be overwritten (immutable registry) | Every retry needs a fresh `backend.tag` (`v2`, `v3`, …) |
| Deploy rejected while the image's security scan is pending (the cluster fail-closes) | Retry with a fresh tag. If it keeps failing, read the reason for real CVE findings |
| Deploy fails mid-flow | Re-run the whole command with a fresh tag |

Useful flags: `--no-wait`, `--strategy rolling|recreate`, `--skip-build` / `--skip-push`
(image already built/pushed), `--skip-distribute` (single-cluster registry),
`--subscription-app-id <id>`. `hsuite redeploy --manifest smart-app.manifest.json` ships a new
version of an existing app (`--app-id`, `--tag`); `--manifest` is required.

## Troubleshooting

| You see | It means | Fix |
|---|---|---|
| `401 Invalid subscription` (boot log: `BaaS init failed: … Invalid subscription … Retry n`) | The appId has no ACTIVE, paid, NFT-minted subscription | Steps 2–3: `hsuite faucet`, then `hsuite subscribe` until it finishes. Re-run it if it stopped. Allow ~60 s after it finishes |
| Boot log `SMART_HOST_URL and XRPL credentials are set but SUBSCRIPTION_APP_ID is not`, and 503s | Wallet set up, no subscription yet | `hsuite faucet`, then `hsuite subscribe` |
| `Invalid app ownership` | `XRPL_SEED` is not the wallet that subscribed this appId | Use the `.env.local` that ran `subscribe` |
| `{"mode":"memory"}` after subscribing | The CLI wrote `.env.local` somewhere other than `smart-app/`, or the backend wasn't restarted | Run `hsuite` from `smart-app/` (or move the file there), then restart the backend |
| Dapp can't reach the backend | `PORT=3000` from init | Set `PORT=3005` in `.env.local` |
| Faucet `rate_limited` | One drip per wallet per UTC day | Wait for `retryAfterSeconds` |
| Faucet 503 `faucet_unfunded` / `faucet_balance_unavailable` / `faucet_quote_unavailable` / `faucet_drip_exceeds_cap` | HSuite-side: the faucet is empty or the price feed is down | Retry later. If it persists, tell HSuite |
| `Signing was denied by policy for entity protocol-treasury-<hash>` during `subscribe` | The cluster treasury that funds the app entity is empty | Nothing client-side fixes it. Tell HSuite, then re-run `subscribe` |
| `Signing was denied by policy for entity account-<hash>` | A validator-signed transfer's source account has no balance | Fund that account, then retry |
| Deploy aborts on `.map` / `.d.ts` in `dist/` | Built with `npm run build` | `npm run build:prod` |

## Command reference (CLI 4.2.0)

| Group | Commands |
|---|---|
| Get on testnet | `init`, `faucet`, `subscribe` |
| Wallet | `login` (pair with the HSuite wallet; no key stored), `logout`, `whoami` |
| Deploy | `deploy`, `redeploy`, plus the granular steps `build`, `push`, `sign` |
| Runtime | `status [--watch]`, `list`, `update` (`--env-set` REPLACES the whole env map), `suspend`, `resume`, `delete` |
| Billing | `usage`, `billing`, `topup`, `renew`, `upgrade` / `downgrade` (`--to-tier`; valid tiers are `builder\|growth\|scale\|enterprise`, whatever `upgrade --help` says), `tier-change` |
| Other | `customer-scope [strict\|permissive]` (default `strict`), `transactions transfer`, `personhood verify`, `verify` |

Letting customers create agents is an app-owner switch made through the SDK, not the CLI:
see `docs/ai/sdk.md`.
