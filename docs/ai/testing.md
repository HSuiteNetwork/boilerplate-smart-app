# Testing & verification runbook

The home for test commands, test lanes and symptom → fix tables. Run backend commands from
`smart-app/` and frontend commands from `ionic-dapp/`.

| Lane | Where | Command | Network? | In CI? |
|---|---|---|---|---|
| Backend type gate | `smart-app/` | `npm run build` (tsc; checks `src` only, specs are excluded) | No | Yes |
| Backend unit | `smart-app/` | `npm test` (jest; includes the cross-app SDK-only guard, §1) | No | Yes |
| Backend e2e | `smart-app/` | `npm run test:e2e` | Live cluster + creds | No |
| Frontend build | `ionic-dapp/` | `npm run build` (production AOT) | No | Yes |
| Frontend unit (karma) | `ionic-dapp/` | `npm test -- --watch=false --browsers=ChromeHeadless` | No | Yes |
| Frontend unit (vitest) | `ionic-dapp/` | `npm run test:vitest` | No | Yes |
| Live smoke | both | §6 | Optional | No |

After a change, run the gate (§7).

## 1. Backend unit tests (smart-app)

```bash
cd smart-app
npm test            # jest, offline
npm run test:watch  # watch mode
npm run test:cov    # with coverage
npm run build       # tsc: the type gate for src
```

Unit specs live under `src/` (`*.spec.ts`, `*.test.ts`, `__tests__/`). The e2e suite has its own
config (`jest.e2e.config.js`, roots `test/e2e/`), so `npm test` never reaches a cluster.

**Run both `npm test` and `npm run build`.** tsc excludes every spec, and jest's ts-jest config
is its own (`strict: false`, `moduleResolution: 'bundler'`). Each catches errors the other
cannot.

**The SDK-only guard** (`src/__tests__/sdk-only-engines-access.spec.ts`) parses every non-test
`.ts` file in `smart-app/src` **and** `ionic-dapp/src`. It fails on:

- any string or template literal naming an engines route:
  `/api/(v3|functions|auth|entities|agents|receipts|transactions|baas|discovery|rules)/…`
  (comments are fine);
- any reach into the SDK client's private transport, or an import of the SDK's `HttpClient`.

It also requires **more than 50** smart-app and **more than 30** ionic-dapp non-test files, so it
can't pass while reading nothing. Both apps must be checked out side by side. A dapp-only
change can therefore fail the backend suite.

### Symptoms

| Symptom | Cause | Fix |
|---|---|---|
| `SyntaxError: Unexpected token 'export'` from `node_modules` (`@noble/hashes`, `@xrplf/...`, `xrpl`) | The SDK pulls in ESM-only packages and jest runs CommonJS. The `transformIgnorePatterns` whitelist + babel-jest transform in `jest.config.js` was removed or narrowed | Restore the whitelist. It must match at any nesting depth (the throwing `@noble/hashes` sits under `@xrplf/isomorphic/node_modules/`) |
| `TS2307: Cannot find module '@hsuite/smart-engines-sdk/nestjs'` in a test, though the SDK is installed | Plain `node` resolution ignores the SDK's `exports` map | Keep `moduleResolution: 'bundler'` in the jest tsconfig block |
| Every async/array assertion fails to compile (`Matchers<T>` lacks `.resolves`, `toHaveLength`, `it.each`) | `@types/jasmine` leaked into the jest compile | Keep `types: ['jest', 'node', 'multer']` in the jest tsconfig block |
| `no non-test source calls an engines route without the SDK` lists `file:line [engines-route]` or `[transport-reach]` | A non-test file in either app builds an engines URL by hand, or reaches into the SDK transport | Call the SDK method. If the SDK has none, that's an SDK gap to raise upstream, not a bypass. Keep the app's own routes off those prefixes |
| `scans both apps` fails | Too few files after a removal (chain-ops: `docs/ai/slim-down.md`), or `ionic-dapp/src` is missing | Check out both apps. If you removed a large part of `smart-app/src`, lower the floor in the same change |

## 2. Backend e2e (smart-app, live cluster)

```bash
cd smart-app
npm run test:e2e               # jest --config jest.e2e.config.js --runInBand
E2E_TOKEN=1 npm run test:e2e   # also the token suite (real testnet transactions)
```

- `--runInBand` is deliberate: the specs hit a live cluster. Per-test timeout is 120 s.
- The harness (`test/e2e/_harness.ts`) loads `smart-app/.env.local`, then the process env. It
  needs `XRPL_SEED` plus `APP_ID` (or `DEPLOYED_APP_ID`), which must be the same id as the
  backend's `SUBSCRIPTION_APP_ID`. `SMART_HOST_URL` defaults to the public testnet gateway.
  `HEDERA_ACCOUNT_ID` / `HEDERA_PRIVATE_KEY` are needed only by the Hedera helpers.
- `SMART_APP_URL` defaults to `http://localhost:3005`; set it only if your backend runs elsewhere.
- `functions` and `token` call your **local smart-app**, so start it first (`npm run dev`) in
  cluster mode. `anchoring` and `storage` go to the cluster through the SDK.
- Getting credentials and a subscription: `docs/ai/cli.md`.

| Symptom | Cause | Fix |
|---|---|---|
| `XRPL_SEED missing` / `APP_ID missing` | No `.env.local`, or the key is absent | Set `APP_ID` to your `SUBSCRIPTION_APP_ID`; getting both is in `docs/ai/cli.md` |
| The token suite reports "skipped" | `E2E_TOKEN` not set | `E2E_TOKEN=1` |
| `fetch failed` / connection refused in `functions` or `token` | Local smart-app not running, or `SMART_APP_URL` points elsewhere | `cd smart-app && npm run dev` in another terminal |

## 3. Frontend tests (ionic-dapp)

```bash
cd ionic-dapp
export CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"  # or your chrome/chromium
npm test -- --watch=false --browsers=ChromeHeadless   # karma: *.spec.ts
npm run test:vitest                                     # vitest: *.vitest.spec.ts
npm run build                                           # production AOT
```

- **Two unit lanes.** Karma runs `*.spec.ts` and excludes `*.vitest.spec.ts`
  (`tsconfig.spec.json`). Vitest (`vitest.config.ts`) runs those: App Host conformance, the
  wallet engine, and `smart-app-auth.service` (customer sign-in). Run both.
- `CHROME_BIN` tells karma-chrome-launcher where Chrome lives. Without it (and with no
  auto-detectable install) karma dies with `No binary for Chrome browser on your platform`.
- `--watch=false` makes it one-shot. `npm test -- --configuration ci` does the same and silences
  progress output. As root or in a container, use `--browsers=ChromeHeadlessNoSandbox` (the
  `karma.conf.js` default).
- Build with `npm run build`, never a bare `ng build`: the `prebuild` hook creates the gitignored
  `src/environments/environment.prod.ts` on a fresh clone.

| Symptom | Cause | Fix |
|---|---|---|
| `No binary for Chrome browser on your platform` | Chrome not found | Set `CHROME_BIN` as above |
| `Module not found: Can't resolve '@hsuite/native-connect-angular'` | Incomplete or drifted install | `rm -rf node_modules && npm ci --legacy-peer-deps`, then clear `.angular/cache` |
| `environment.prod.ts` not found on build | A bare `ng build` skipped the `prebuild` hook | `npm run build` |
| Tests hang, browser never captured | Watch mode + no display | `--watch=false` (or `--configuration ci`) |

## 4. What `ng test` cannot catch: page specs stub templates

Page specs (e.g. `tabs`, `website`) replace the component template, for example:

```ts
.overrideComponent(TabsPage, { set: { template: '<ng-content/>' } })
```

They test class logic only. **DOM and visibility regressions in the real templates are invisible
to unit tests**: a broken `*ngIf`, a missing button or a mis-bound property stays green. After
any template or UI change, check the live app:

```bash
cd ionic-dapp && npm start   # http://localhost:8105
```

In dev mode Angular exposes `window.ng`: select an element in devtools, then
`ng.getComponent($0)`.

## 5. Angular ICU template trap (code samples in templates)

**Symptom:** a template parse error, "Invalid ICU message" or "unexpected character EOF — do you
have an unescaped `{` in your template?".

**Cause:** Angular parses `{ ..., ..., ... }` blocks as ICU expressions, so inline JSON-looking
content (a code sample in a `<pre>`, an example payload) breaks compilation.

**Fix:** put code samples in TS string properties (`readonly codeExample = \`...\``) bound into
the template. The tutorial widget (`widgets/tutorial/`) follows this pattern.

## 6. Local run: boot states and smoke checks

Both apps have entries in `.claude/launch.json` (`smart-app` → :3005, `ionic-dapp` → :8105).
By hand, in two terminals:

```bash
cd smart-app  && npm run dev    # http://localhost:3005 (reads smart-app/.env.local)
cd ionic-dapp && npm start      # http://localhost:8105
```

Every boot logs `Validating environment configuration...`, then
`Smart App running on http://localhost:3005` and `Swagger docs at http://localhost:3005/api/docs`.
The mode is decided at boot; the model behind the three states is in `docs/ai/platform.md`.

| State | What the boot log says | What requests get |
|---|---|---|
| **Open mode** (no credentials at all) | `SMART_HOST_URL not set, BaaS features disabled` (or `BaaS auth skipped (no real chain credentials)…`), then `OPEN MODE: no credentials configured — /baas/* routes are served by LOCAL in-memory stores and require no auth…` | Everything served from local in-memory stores, no auth. This WARN is by design; don't "fix" it |
| **Cluster mode** (local) | `BaaS auth: xrpl r…, host …, appId …`, `BaaS auth step 1/3 …`, `2/3 …`, `3/3: challenge verified → session token cached`, `Bound to existing smart-app <appId>` | A customer bearer on every non-`@Public` route; an anonymous call is a 401 naming `CustomerSessionClient.login` |
| **Cluster mode** (deployed pod) | `BaaS auth: in-cluster deployment context (APP_TOKEN), host …, appId … — cluster mode` | As above |
| **Credentials configured, not authenticated** | `NOT AUTHENTICATED: credentials are configured …`, plus one of `BaaS init failed: <reason> … Retry n in Xs.` or `BaaS auth: SMART_HOST_URL and XRPL credentials are set but SUBSCRIPTION_APP_ID is not …` | **503** on every non-`@Public` route: `this smart-app is not authenticated against the cluster…`. Not open mode. A failed auth retries in the background (15 s, doubling, 5 min cap) |

Smoke checks:

```bash
curl -s http://localhost:3005/api/health        # @Public: "status":"ok", "baas":{"registered":true|false,"appId":…}
curl -s http://localhost:3005/functions/status  # @Public: {"mode":"memory"} or {"mode":"cluster"}
curl -s http://localhost:3005/baas/status       # open mode: {"mode":"memory","appId":null}; cluster, anonymous: 401
curl -s http://localhost:8105/ | grep -o '<title>[^<]*</title>'   # the dapp's <title>
```

`baas.registered: true` on `/api/health` is the proof of cluster mode. In cluster mode the
anonymous 401 from `/baas/status` is itself proof that enforcement is on.

| Symptom | Cause | Fix |
|---|---|---|
| Backend exits at boot with `Environment validation failed` | A malformed var in `.env.local` | Fix the flagged var. The XRPL and cluster vars are optional by design; don't make them required |
| Every non-public route is a 503 "not authenticated against the cluster" | Credentials configured but not authenticated (table above): host unreachable at boot, `SUBSCRIPTION_APP_ID` missing, or only `VALIDATOR_API_KEY` set | Read the boot log. Host down: wait for the retry. Missing `SUBSCRIPTION_APP_ID`: `docs/ai/cli.md`. For the local sandbox, unset every credential, `VALIDATOR_API_KEY` included |
| Boots in open mode though `.env.local` has credentials | Started from outside `smart-app/`, so `.env.local` wasn't found | `cd smart-app` first (`npm --prefix smart-app run dev` also works) |
| The dapp's API calls fail after `hsuite init` | `hsuite init` wrote `PORT=3000` into `.env.local`; the dapp expects `:3005` | Set `PORT=3005` in `smart-app/.env.local` (`docs/ai/cli.md`) |
| The dapp serves but renders a blank screen | Drifted `@hsuite/native-connect-*` install (lockfile bypassed) | `rm -rf node_modules && npm ci --legacy-peer-deps`, clear `ionic-dapp/.angular/cache`, restart `ng serve` |
| The dapp is up but every API call fails | Backend not running, or wrong `smartAppUrl` in `src/environments/environment.ts` | Start smart-app; `smartAppUrl` must be `http://localhost:3005` |
| Widgets render empty in cluster mode | No connected wallet, so the dapp couldn't sign in and the guard answers 401 | Connect a wallet; the dapp then signs in against the host. Still 401? The browser console shows `customer sign-in refused by the host (<status>)` or `customer sign-in failed` |
| A create answers 202 `Still processing (operationId …)` | The SDK's wait budget ran out while the cluster's ceremony keeps running (`OperationPendingError`) | Not a failure. Check the entity list before creating again; re-sending starts a second create |
| A create answers 409 `Aborted (operationId …)` | The cluster journal recorded an abort (`OperationAbortedError`); that operation will not finalize | Start a new create if you still want the entity |
| An agent finalize answers 502 `… unusable result (operationId …)` | The host finalized the agent but returned no registry `agentId` (`OperationResultInvalidError`) | The agent exists: don't re-send. The host must be a release that returns the agentId for an async agent |

## 7. The gate (after every change)

Gate the half you touched, but **any change under `ionic-dapp/src` also runs smart-app
`npm test`** (the SDK-only guard in §1 scans the dapp). Check both modes when it matters: open
mode always, cluster mode once you have credentials (`docs/ai/cli.md`).

**Backend half**, from the repo root:

```bash
cd smart-app
npm run build      # must be clean
npm test           # must be green
npm run dev        # leave running, then in a second terminal:
curl -s http://localhost:3005/api/health        # "status":"ok", baas.registered as expected
curl -s http://localhost:3005/functions/status  # the mode you expect
```

**Frontend half**, from the repo root:

```bash
cd ionic-dapp
npm run build
npm test -- --watch=false --browsers=ChromeHeadless
npm run test:vitest
npm start          # load http://localhost:8105 and check the UI by eye (§4)
```

Stop the dev servers when done. Never claim green from unit tests alone after a UI change (§4).
