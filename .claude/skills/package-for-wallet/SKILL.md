---
name: package-for-wallet
description: Use when preparing your widget/app to be embedded in the HSuite wallet ("ship to the wallet", "make it wallet-ready", "hand off to HSuite") — package it as a content-package + WidgetManifestV2 so the HSuite team mounts it with zero rework.
---

# Package for the wallet

**Read `docs/ai/wallet-handoff.md` in full first.** It owns the package shape, the manifest field
list and what the HSuite team does. This skill is the checklist over it. Model everything on
`ionic-dapp/src/app/widgets/tutorial/`. Do not invent a shape.

## Preconditions

- [ ] The app already runs standalone as a widget (`add-widget` skill).

## Checklist (follows "What you deliver")

- [ ] **1 — Root component**: standalone, injects capabilities, assumes no route context.
- [ ] **2 — Routes const**, named and shaped as in the handoff doc.
- [ ] **3 — `index.ts`** exporting exactly the root component and the routes const.
- [ ] **4 — Manifest.** Copy `tutorial.widget.ts` to `<app>.widget.ts`. Fill **every** row of
      "Manifest fields" (each one you must set is marked `⟵ CHANGE`). Drop the `as WidgetManifestV2` cast.
- [ ] **5 — Launcher tile.** Copy `tutorial-launcher.component.ts` and set its `⟵ CHANGE` URL
      to `/<your id>`.
- [ ] **6 — Clean content**: no providers, no imports from the shell (`environments/`,
      `providers/`), no native-connect-angular UI.
- [ ] **7 — Backend.** If the content calls your smart-app, agree the URL and auth with the
      HSuite team. Embedded behaviour is unverified (the "Unverified" notes at the end of the
      handoff doc).

## Verify & hand off

- [ ] From `ionic-dapp/`: `npm run build`, karma and `npm run test:vitest` (commands in
      `docs/ai/widget-host.md`, step 6 of "Add your app").
- [ ] Type-check `<app>.widget.ts` and the tile separately. Nothing imports them, so the build
      skips them ("The reference package" in the handoff doc).
- [ ] No reference defaults are left: no `⟵ CHANGE` markers, no tutorial id or URL.
- [ ] Hand the HSuite team `widgets/<your-app>/` and point them at "What the HSuite team does".
