---
name: run-and-verify
description: Use when running the apps locally, verifying a change works, or smoke-testing — launch smart-app (:3005) and ionic-dapp (:8105), read the boot log against the documented states, then run the gate.
---

# Run and verify

A checklist. Commands, boot-log strings and symptom → fix tables live in `docs/ai/testing.md`;
read the section named in each step.

## 1. Install (first run only)

- [ ] `cd smart-app && npm install --legacy-peer-deps`
- [ ] `cd ionic-dapp && npm ci --legacy-peer-deps` (committed lockfile; never a plain `npm install`)

## 2. Launch

- [ ] Backend from `smart-app/`: `npm run dev` → http://localhost:3005 (Swagger at `/api/docs`).
      It reads `smart-app/.env.local` (none = open mode).
- [ ] Frontend from `ionic-dapp/`: `npm start` → http://localhost:8105.
- [ ] With preview/browser tooling that reads `.claude/launch.json`, prefer the `smart-app` and
      `ionic-dapp` entries over raw background shells.

## 3. Read the boot log

- [ ] Match the backend log against the state table in `docs/ai/testing.md` §6: open mode,
      cluster mode, or credentials configured but not authenticated. The open-mode WARN is by
      design; don't "fix" it. The third state is not open mode: it 503s every non-public route.
- [ ] If you expected cluster mode and didn't get it, use the §6 symptom table. Going live is
      `docs/ai/cli.md`.

## 4. Smoke checks

- [ ] Run the curls in `docs/ai/testing.md` §6. `GET /api/health` with `baas.registered: true`
      is the proof of cluster mode.
- [ ] Open http://localhost:8105: the **Home** tab is the landing; the **Example** tab mounts the
      tutorial through the App Host.

## 5. Verify a change

- [ ] Run the gate in `docs/ai/testing.md` §7 for the half you touched. Any `ionic-dapp/src`
      change also runs smart-app `npm test`.
- [ ] UI changes: check them by eye at :8105; page specs stub templates (`docs/ai/testing.md` §4).
- [ ] Report which lanes ran and passed. A skipped lane is not a pass.
