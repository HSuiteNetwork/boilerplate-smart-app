---
name: add-widget
description: Use when adding your app / a new tab / a hosted widget to the ionic-dapp shell — mounting a component through the Native Connect App Host (WALLET_PORT, HostedApp, hs-app-host-outlet) instead of hand-rolling routing or wallet wiring.
---

# Add a widget (hosted app)

**Read `docs/ai/widget-host.md` in full first.** It owns the contract and the steps; this skill is
the checklist over its "Add your app" section. Model your work on `src/app/widgets/tutorial/`.
This is the frontend path only. For a backend endpoint, use `add-feature`.

## Checklist

- [ ] **1 — Root component** in `src/app/widgets/<your-app>/`, copied from the tutorial. All
      internal navigation stays inside it.
- [ ] **2 — Register a `HostedApp`** in `src/app/widgets/app-registry.ts`. Its `id` names the
      mount injector. The URL comes from step 4.
- [ ] **3 — Host component.** Bind a class property (`protected readonly app = MY_APP;` with
      `[app]="app"`). A bare const in the template fails AOT. Don't touch `APP_HOST_BINDING`.
- [ ] **4 — Route and tab** in `tabs-routing.module.ts` and `tabs.page.ts`. Route path, tab `id`
      and tab `path` agree. A multi-page app adds its routes const as `children`. If you replace
      `example`, update the Home CTA.
- [ ] **5 — Wallet.** Inject the capabilities, never re-provide them. Submit through
      `SubmissionController`. Gate on `WALLET_PORT` accounts, not `*walletConnected`.
- [ ] **6 — Backend calls** go through `HttpClient` to `environment.smartAppUrl` ("Calling your
      smart-app").
- [ ] **7 — Navbar** only when `APP_HOST_PROFILE` is `'compact'` ("Navigation inside your widget").
- [ ] **8 — Verify** with the command block in step 6 of "Add your app": `npm run build` (never a
      bare `ng build`), karma, `npm run test:vitest`, then `npm start` and open your tab on :8105.
      Confirm it renders inside the outlet and a submit reaches the wallet.

## Invariants most often violated here

1. **The host renders through `<hs-app-host-outlet>`.** Mounting your component straight into a
   route works standalone and breaks the embedded path.
2. **Capabilities are root-provided: inject, don't re-provide.** A component-level
   `SubmissionController` or `AccountSelectionStore` splits state from the root singleton.
3. **The package's `index.ts` exports only the root component and the routes const.**

## Graduating into the wallet

Once it runs standalone, use the `package-for-wallet` skill and `docs/ai/wallet-handoff.md`.
