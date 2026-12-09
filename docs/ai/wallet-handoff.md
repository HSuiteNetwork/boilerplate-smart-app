# Wallet handoff: deliver your app for zero-rework embedding

Your app runs standalone here (`docs/ai/widget-host.md`). To run it **inside the HSuite wallet**
as well, the wallet team copies your content package into their repo. Delivered in the shape below,
their job is two lines: one registry entry and one route block. This doc owns that shape, the
checklist and the manifest field list. The `package-for-wallet` skill is the checklist over it.

It works because the App Host contract (`HostedApp`, `AppHostBinding`, `AppHostOutletComponent`,
`WALLET_PORT`, `AccountSelectionStore`, `SubmissionController`) lives in
`@hsuite/native-connect-widget-shell` and `@hsuite/native-connect-wallet-adapters`, and the
manifest types live in `@hsuite/native-connect-types`. Pins: the "move together" invariant in
`AGENTS.md`.

## The reference package: `ionic-dapp/src/app/widgets/tutorial/`

| File | What it is |
|---|---|
| `tutorial.component.ts` | The standalone root component (`app-tutorial`), the whole app. |
| `tutorial.routes.ts` | `TUTORIAL_CONTENT_ROUTES`. The tutorial is one view, so it is `[{ path: '', component: TutorialComponent }]`. |
| `index.ts` | The content-package barrel. It exports exactly the root component and the routes const. |
| `tutorial.widget.ts` | `boilerplateWidget`, the `HsuiteWidget` object (`{ manifest, component }`) the wallet's registry stores. |
| `tutorial-launcher.component.ts` | The marketplace tile (the manifest's `component`). It navigates to `/my-smart-app`, marked `⟵ CHANGE`: it must equal `manifest.id`. |

Copy this structure to `widgets/<your-app>/`. Three things about the reference as it is today:

- **Nothing imports `tutorial.widget.ts` or the launcher**, so `npm run build` never compiles them.
  A green build says nothing about your manifest. Type-check your `<app>.widget.ts` yourself:
  open it in a TypeScript editor, or import it from a `*.spec.ts` so the karma run type-checks it.
- **The `as WidgetManifestV2` cast hides missing required fields.** Drop it in your copy;
  `HsuiteWidget.manifest` is already typed, so TypeScript then checks every field.
- **`⟵ CHANGE` marks every field you must set**, plus the launcher URL. The table below is the
  full list; `size`, `apiEndpoints`, `networkAccess` and the rendering flags keep sensible defaults.

## What you deliver

1. **A standalone root component** with a unique selector that renders your whole app. If it has
   sub-pages, it owns an `<ion-router-outlet>`. It assumes no route context, and it gets wallet
   capabilities by **injecting** `WALLET_PORT`, `AccountSelectionStore` and `SubmissionController`,
   never by providing them.
2. **A routes const**, `export const <APP>_CONTENT_ROUTES: Routes = [...]`. For sub-pages, use lazy
   `loadChildren` entries plus a `'' → redirect` default. A single-view app routes `''` to its root,
   like the tutorial. Keep all navigation inside it. Standalone, these routes become the tab
   route's `children` (`docs/ai/widget-host.md`, "Navigation inside your widget").
3. **A one-file `index.ts`** exporting exactly those two names. It is the only surface the wallet
   imports. Don't export services or stores.
4. **`<app>.widget.ts`**: a `HsuiteWidget` from `@hsuite/native-connect-types`, with every field
   below filled in.
5. **A launcher tile**: a tiny standalone component (the manifest's `component`) that routes to
   `/<id>`.
6. **Content identical standalone and embedded.** Content declares no providers and imports nothing
   from the shell (`environments/`, `providers/`). It uses no native-connect-angular UI
   (`hsuite-wallet-button`, account chip, `WalletUiService`, `*walletConnected`), because the host
   owns wallet chrome.

## Manifest fields (the canonical list)

From `WidgetManifest` / `WidgetManifestV2` in `@hsuite/native-connect-types`
(`node_modules/@hsuite/native-connect-types/dist/widget.types.d.ts`). "⟵" means the reference
marks the field `⟵ CHANGE`.

| Field | Required | Set to | ⟵ |
|---|---|---|---|
| `id` | yes | kebab-case, unique; also the fullscreen route `/<id>` and the tile's URL | ⟵ |
| `name`, `description`, `author` | yes | display name, 2–3 sentences, you or your org | ⟵ |
| `version` | yes | your app's semver | ⟵ |
| `type` | yes | `free` \| `freemium` (legacy) \| `subscription` \| `one-time` | ⟵ |
| `category` | yes | `defi` \| `nft` \| `analytics` \| `security` \| `news` \| `tools` \| `gaming` | ⟵ |
| `size` | yes | `icon` for a fullscreen smart-app's tile | |
| `icon` | yes | ionicon name or SVG path | ⟵ |
| `permissions` | yes | `{ permission, reason, optional }[]`; the wallet shows `reason` before mounting | ⟵ |
| `accountAccess` | yes | `none` \| `single` \| `multiple` \| `all` | ⟵ |
| `apiEndpoints` | yes | external hosts your app calls | |
| `networkAccess` | yes | `true` if it makes network calls | |
| `previewImage`, `screenshots` | yes | marketplace preview path; at least 2 screenshot paths | ⟵ |
| `tags` | yes | lowercase | ⟵ |
| `dateCreated` | yes | ISO date | ⟵ |
| `themeCompatible`, `responsive` | yes | rendering flags | |
| `hasFullPage` | no | `true` for a fullscreen app | |
| `experienceType` | no | `smart-app` | |
| `executionContext` | no | `wallet-fullscreen` | |
| `targetAudience` | no | `end-user` \| `organization` \| `developer` | |
| `shellNavbar` | no | `'app'` if your content draws `<hs-app-navbar>`; the default `'host'` draws the host's header | |
| `supportedNetworks` | no | `'ledger:network'` ids your app targets | ⟵ |
| `smartAppId` | no | required for `subscription` widgets | |

Other optional V2 fields (pricing, `featured`, `parentAppId`, …) are documented in the same
`.d.ts`. Next to `manifest`, set exactly one of `component` / `loadComponent`. The typings prefer
`loadComponent` (lazy); the reference uses `component`.

## What the HSuite team does

Given your `index.ts` and `<app>.widget.ts`, the wallet team:

1. Adds one line to `WIDGET_REGISTRY`: `['<your-id>', yourWidget],`
2. Adds one route block to `app.routes.ts`: their own host wrapper, with your routes as children:
   ```ts
   {
     path: '<your-id>',
     loadComponent: () => import('./widgets/freemium/<your-id>/<your-id>-host.component').then(m => m.YourHost),
     loadChildren:  () => import('./widgets/freemium/<your-id>').then(m => m.<APP>_CONTENT_ROUTES),
   }
   ```

The host wrapper owns the branding, the exit and the injector gating. You change nothing in your
content.

**Unverified from this repo:** the wallet-side names (`WIDGET_REGISTRY`, `app.routes.ts`, the
`freemium/` folder, its `<hs-app-host-chrome>` wrapper) and how that wrapper combines your root and
your routes. The published packages ship `<hs-app-host-bar>` for host chrome.

**Unverified: backend calls when embedded.** Standalone, auth to your smart-app comes from the
shell's root interceptor (`docs/ai/widget-host.md`, "Calling your smart-app"), which is not part of
your package. Whether the wallet attaches a customer session, or lets content inject `HttpClient`
at all (its binding denies anything outside the capability tokens by default), can't be checked
here. Agree the backend URL and auth with the HSuite team before you hand off.
