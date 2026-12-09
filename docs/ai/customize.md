# Make it yours — what to change, what to keep, and how

This boilerplate is a **working dual-mode app**, not an empty skeleton. The rule for customizing it:

> Everything that is **your product's identity and features** is yours to change. Everything that
> makes **zero-cred boot** work and makes the **same widget run standalone and inside the wallet**
> is load-bearing — leave it. When unsure, change one thing, run the gate
> (`docs/ai/testing.md` §7), and confirm both modes still work.

The three tiers below say which is which, and how to change the safe things. The full, reasoned
"never touch" list is the **Invariants** in `AGENTS.md`; this doc is the how-to.

---

## 1. Change freely — this is where you make it your app

| You want to… | Do this | Where |
|---|---|---|
| **Rename / rebrand** | Set the app name + id; change the navbar logo text and the browser tab title | `ionic-dapp/src/environments/environment*.ts` (`appName`, `appId`); `logoText` on `<hs-app-navbar>` in `tabs/tabs.page.html`; `<title>` in `src/index.html`; `smart-app/smart-app.manifest.json` (`name`) |
| **Change the logo image** | Point the navbar at your asset (or replace the file) | `logoSrc` on `<hs-app-navbar>` in `tabs/tabs.page.html` → `assets/icon/hsuite_colored.svg` (swap the SVG or the path) |
| **Recolor / theme** | Change the brand color + tokens — see the **Theming** section below | `ionic-dapp/src/theme/variables.scss` (light `:root` + `body.dark` blocks) |
| **Target a different ledger / network** | Change the ledger + network everywhere they're declared | `environment.ts` + `environment.e2e.ts` (`ledgerId`, `networkId`); `supportedNetworks` in your widget manifest (`widgets/<app>/<app>.widget.ts`) |
| **Point at your backend** | Set the smart-app URL (`http://localhost:3005` locally) | `environment.ts` (`smartAppUrl`); deployed builds: `environment.prod.ts` |
| **Change the tabs** | Edit the `tabs` array + the child routes | `tabs/tabs.page.ts` (`readonly tabs`) + `tabs/tabs-routing.module.ts` |
| **Change the Home landing** | Edit the landing copy/layout | `ionic-dapp/src/app/website/home/` |
| **Add your app (a tab / widget)** | Register a `HostedApp`, host it, add a tab, use the wallet | **`docs/ai/widget-host.md`** + the `add-widget` skill |
| **Add a backend endpoint** | A dual-mode module (SDK service + in-memory store) | **`docs/ai/extend.md`** Recipe A + the `add-feature` skill |
| **Drop the chain-ops examples** | Remove accounts/tokens/transfers if you don't need them | **`docs/ai/slim-down.md`** |
| **Ship into the HSuite wallet** | Package as a content-package + manifest (zero HSuite rework) | **`docs/ai/wallet-handoff.md`** + the `package-for-wallet` skill |
| **Go live (cluster mode, subscription, deploy)** | Follow the CLI lifecycle | **`docs/ai/cli.md`** + the `deploy-testnet` skill |

The tutorial widget (`widgets/tutorial/`) is a **deletable example** — swap it for your app (per
`widget-host.md`) and remove it.

---

## 2. Change carefully — allowed, but there's one rule to respect

| You want to… | The rule you must not break |
|---|---|
| **Add a backend module / controller** | A literal route (`/x/templates`) must register **before** a `:param` catch-all (`/x/:id`): controller-array order in the module, method order inside a controller. Follow `rules.module.ts` and put a comment (`docs/ai/architecture-map.md` §1.2, `docs/ai/extend.md` A3). |
| **Call the engines** | **Through the SDK only.** A hand-built engines URL (`/api/v3/…`, `/api/functions/…`, `/api/auth/…`, …) in any non-test file of either app fails `npm test` (`docs/ai/testing.md` §1). Keep your own routes off those prefixes. SDK usage: `docs/ai/sdk.md`. |
| **Add environment variables** | New vars in `smart-app/src/config/env-validation.ts` must be **`.optional()` or defaulted**, so zero-cred boot keeps working. Fail at request time, not boot. |
| **Add routes/auth** | Routes are **guarded by default** (global customer-session guard). Only add `@Public()` for genuinely public routes; don't sprinkle it to silence a 401. A route that writes with the **app's own authority** (it spends the app's key or a platform-paid write) takes this app's `@AppOwnerOnly()` from `src/auth/app-owner-only.ts`, never the SDK's bare one. |
| **Change the navbar** | It's a dumb dual-host component — it emits `itemSelect`/`logoClick` and the host routes. Feed it `[items]`; don't hard-wire navigation inside it. An item with `children` opens a dropdown and doesn't navigate (no `itemSelect` for the parent) — make every destination a leaf. It's a docked bar: `tabs.page.scss` starts `ion-tabs` below it (`--shell-bar-h`, which follows the bar's own collapse state), so pages need no top offset. |
| **Edit the wallet-handoff manifest** | Keep the `WidgetManifestV2` shape (`docs/ai/wallet-handoff.md`); fill in the `⟵ CHANGE` fields, don't restructure the object. |

---

## 3. Never change — load-bearing (changing it breaks the boilerplate)

Everything in the **Invariants** of `AGENTS.md`, and every `core-scaffold` row in
`docs/ai/architecture-map.md` (stores, guards, sign-in, App Host wiring, pins,
runtime dot-JSON files, sentinels). If something looks unwired or pointless, check those two
before deleting. When the docs conflict with the code, the **code wins**.

---

## Theming — make it your brand

All theme tokens live in one file, **`ionic-dapp/src/theme/variables.scss`**, in two blocks:

- **`:root { … }`** — the **light** theme (the default).
- **`body.dark { … }`** — the **dark** theme overrides.

The active theme is a **`.dark` class on `<body>`**, managed by `ThemeService`
(`services/theme.service.ts` — `toggleTheme()` / `setTheme('light'|'dark')` / `isDark()`). It
follows the OS preference, persists to `localStorage`, and the navbar's theme button flips it.
**Light is the default.**

### Change your brand color

Edit `--ion-color-primary` and its family in **both** blocks. The `-rgb` value must match the hex
(Ionic uses it for opacity), `-shade` ≈ 12% darker, `-tint` ≈ 12% lighter:

```scss
:root {                                   /* light */
  --ion-color-primary: #3880ff;
  --ion-color-primary-rgb: 56, 128, 255;  /* SAME color in RGB */
  --ion-color-primary-contrast: #ffffff;  /* text on the color */
  --ion-color-primary-shade: #3171e0;
  --ion-color-primary-tint: #4c8dff;
}
body.dark {                               /* dark — usually a lighter primary */
  --ion-color-primary: #4a9eff;
  --ion-color-primary-rgb: 74, 158, 255;
  /* …contrast / shade / tint */
}
```

### The other knobs (same two blocks)

`--ion-background-color` (page background), `--border-flat` (hairlines), `--border-radius-*`
(corner scale), `--gradient-primary`. The navbar's background and hairline are
`--app-navbar-bg` / `--app-navbar-border`. They are **not** declared in `variables.scss` today
(the bar falls back to `--ion-background-color`, see `tabs/tabs.page.scss`), so add them to both
blocks to set them.

### You don't restyle the wallet UI — it inherits

`theme/native-connect-tokens/` (`_theme-bridge.scss`, `_tokens.scss`, `_toast-tokens.scss`) is a
**bridge** that maps your tokens onto the native-connect components — the wallet-connect UI, the
toasts, and hosted widgets. Set the tokens above and those inherit your theme automatically; don't
hand-style them.

The navbar's wallet control is `<hsuite-wallet-button>` (configured once by `provideWalletUi()` in
`app.module.ts`). Its overlays are sized by the package's `wallet-ui.scss` (`@use`d in
`global.scss`), and the chip follows the navbar's `--app-navbar-control-*` properties; override
`--hs-connect-chip-height` / `-radius` / `-border` / `-bg` only if the chip must differ from the
other `[end]` controls.

**Always edit both blocks, then check both modes** — run `npm start` (:8105) and use the navbar's
theme button to verify light *and* dark. (A single-theme design is a deliberate choice; the default
ships both.)

---

## The customization workflow (how to do it safely)

1. **One change at a time.** Rebrand, then verify. Add an endpoint, then verify. Don't batch —
   a break in one change hides a coupling in another.
2. **Run the gate after each change:** `docs/ai/testing.md` §7 (or the `run-and-verify` skill).
   Gate the half you touched; any `ionic-dapp/src` change also runs smart-app `npm test`.
3. **Check both modes when it matters.** Open mode always; cluster mode once you have
   credentials (going live: `docs/ai/cli.md`). The entity `prepare-*`/`finalize-*` routes and
   `/rules/simulate` honestly 503 in open mode; that's correct.
4. **Verify UI changes visually.** Page specs stub templates, so green unit tests don't prove the
   UI renders (`docs/ai/testing.md` §4).
5. **Let the skills drive.** `add-widget`, `add-feature`, `slim-down`, `package-for-wallet`,
   `deploy-testnet` each encode the safe path for their task.

Golden test that you kept the boilerplate's core: after your changes, a fresh clone still runs both
apps with **zero credentials** and shows `{"mode":"memory","appId":null}` on `/baas/status`.
