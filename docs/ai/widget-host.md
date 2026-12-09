# Widget host: the shell/widget contract (Native Connect App Host)

The ionic-dapp is a **shell**: wallet connect, theming, navigation and an **App Host** are already
wired. Your app is a **hosted widget**, and the same content component runs under two hosts:

- **Standalone**: this dApp is the host (`npm start` in `ionic-dapp/` → http://localhost:8105).
- **Embedded**: the HSuite wallet is the host and mounts your widget inside itself
  (`docs/ai/wallet-handoff.md`).

This doc owns the contract and the steps to add your app. File map: `docs/ai/architecture-map.md`.

## Packages

| Package | What your widget uses from it |
|---|---|
| `@hsuite/native-connect-widget-shell` | `HostedApp`, `AppHostOutletComponent` (`<hs-app-host-outlet>`), `APP_HOST_BINDING` / `AppHostBinding`, `APP_HOST_PROFILE`, `AppNavbarComponent` (`<hs-app-navbar>`), `AccountSelectionStore`, `SubmissionController`. Its `/testing` subpath has the binding conformance suite. |
| `@hsuite/native-connect-wallet-adapters` | `WALLET_PORT` + the `WalletPort` type. `StandaloneWalletAdapter` is the shell's implementation; your widget never touches it. |
| `@hsuite/native-connect-types` | `HsuiteWidget` / `WidgetManifestV2`, only for the wallet handoff manifest. |
| `@hsuite/native-connect-angular` | Shell-only: `provideWalletUi` and the navbar's `<hsuite-wallet-button>`. Keep it out of widget content. |

The seven `@hsuite/native-connect-*` packages are pinned in `ionic-dapp/package.json`, locked by
the committed `package-lock.json`, and must move together. The rule and the current pins are in the
`AGENTS.md` invariants.

## How the shell mounts a widget

1. **`HostedApp`** is `{ id, component, permissions? }`, declared in `src/app/widgets/app-registry.ts`.
   `component` is what mounts. `id` only names the mount injector (`standalone-app-host:<id>`).
   It does not set the URL.
2. **A host component** renders the outlet, bound to a component property.
   `src/app/widgets/tutorial-host.component.ts`:

   ```ts
   @Component({
     selector: 'app-tutorial-host',
     standalone: true,
     imports: [AppHostOutletComponent],
     changeDetection: ChangeDetectionStrategy.OnPush,
     template: `<hs-app-host-outlet [app]="app" />`,
   })
   export class TutorialHostComponent {
     protected readonly app = TUTORIAL_APP;
   }
   ```

   The template can only see class members, so `[app]="MY_APP"` with a bare imported const fails
   AOT. `<hs-app-host-outlet>` is the same renderer the wallet uses. Never mount your component
   straight into a route.
3. **`APP_HOST_BINDING`** decides the mount injector. Standalone, `app.module.ts` provides
   `StandaloneAppHostBinding` (`src/app/providers/standalone-app-host.binding.ts`). It is a thin
   child injector with no providers and no gating, so everything falls through to root. The wallet
   provides its own binding. Your content references neither.
4. **A tab and a route.** `src/app/tabs/tabs-routing.module.ts` has
   `{ path: 'example', component: TutorialHostComponent }`: an eager route whose host is imported
   at the top of the file. `src/app/tabs/tabs.page.ts` has a matching
   `{ id, path, label, icon }` entry in `tabs`. Three things must agree: the route `path`, the
   tab `id` (it is also `<ion-tab-button [tab]>`), and the tab `path`. The Home page CTA links to
   `/tabs/example` (`src/app/website/home/home.page.html`), so rename it with the route.

## Wallet capabilities

All three are root singletons (`app.module.ts` and `src/app/providers/wallet-engine.providers.ts`).
**Inject them; never re-provide them.** A component-level copy splits state from the root
instance, and Ionic modals opened through `ModalController` resolve the root one.

| Inject | Use it for |
|---|---|
| `SubmissionController` | **The submit path.** `submit(account => buildPayload(account))`, `submitBatch(...)` and `signMessage(...)` re-validate the active account, run single-flight, and drive `phase` / `result` / `busy` / `errorMessage` for the banner. |
| `AccountSelectionStore` | The active account (`activeAccount()`, `activeLedger()`, `state()`). |
| `WALLET_PORT` | `accounts()` / `suggestedAccount()` signals and `getCapabilities()`. Its `submit` / `sign` are low level; go through `SubmissionController` for anything a user submits. |

**Gating.** Show interactive controls when `inject(WALLET_PORT).accounts().length > 0`. The
navbar's wallet button already offers connect. Don't use `*walletConnected` in widget content:
it reads native-connect-angular's own session, not `WALLET_PORT`, and draws nothing when
disconnected unless you give it an `else` template.

## Calling your smart-app

- Use `HttpClient` (not `fetch`) with URLs that start with `environment.smartAppUrl`
  (`http://localhost:3005`). The root `SmartAppAuthInterceptor` (`app.module.ts`) attaches the
  customer bearer to those requests only. `fetch()` or any other base URL goes out bare.
- In cluster mode, the first call signs the customer in through `SmartAppAuthService`. It reads
  `appId` + `hostUrl` from `GET {smartAppUrl}/api/health`, picks the connected account (XRPL
  first, else the first one) and runs the SDK's `CustomerSessionClient.login` against `hostUrl`:
  the wallet signs the challenge (the user sees a sign prompt) and the bearer is kept in memory. A
  401 clears it and retries once. With no connected account the request goes out bare and comes
  back 401.
- In open mode (health reports the app not registered) no header is sent and none is needed.
  The guard's three states are in `docs/ai/platform.md`.
- Sign-in is the dApp's only call to the engines host, and the SDK's `/customer-session` entry is
  the only SDK import `sdk-only-engines-access.spec.ts` allows in `ionic-dapp/src`. Everything
  else goes to `smartAppUrl`.

## Navigation inside your widget

- **Single view:** nothing to wire.
- **Several pages:** the root component owns an `<ion-router-outlet>`, and the routes const from
  the content package (`docs/ai/wallet-handoff.md`) becomes the tab route's children:
  `{ path: 'my-app', component: MyAppHostComponent, children: MY_APP_CONTENT_ROUTES }`.
  No route in this repo uses `children` yet, so open each sub-page on :8105 after wiring.
- **Navbar:** inject `APP_HOST_PROFILE`.
  - `'full'` is the standalone shell and the token's default; nothing here provides it. The
    shell's navbar is already on screen, so don't draw a second one. Add pages as tabs. If you
    give a tab `children`, note that `onSelectTab` in `tabs.page.ts` routes top-level ids only.
  - `'compact'` is the wallet's fullscreen host for a manifest with `shellNavbar: 'app'`. Render
    `<hs-app-navbar>` (import `AppNavbarComponent`) in-flow at the top of your root. The host
    projects its controls into `[end]`.
  - Either way, feed it `[items]` and `[activeId]` and route in `(itemSelect)`. An item with
    `children` opens a dropdown and does not emit `itemSelect`, so every destination is a leaf.
    The navbar registers only its own icons, so `addIcons` the ones you pass.
- Pages under the shell need no top padding: `tabs.page.scss` offsets `ion-tabs` by
  `--shell-bar-h`.

## Add your app

1. **Root component.** Create `src/app/widgets/<your-app>/<your-app>.component.ts` (standalone,
   `OnPush`), copied from `src/app/widgets/tutorial/tutorial.component.ts`. Add the content-package
   `index.ts` and routes const now (shape: `docs/ai/wallet-handoff.md`).
2. **Register it** in `src/app/widgets/app-registry.ts`:
   `export const MY_APP: HostedApp = { id: 'my-app', component: MyAppComponent };`
   (The tutorial wraps its root in `TutorialStandaloneApp`; a wrapper is optional.)
3. **Point a host at it.** Set `protected readonly app = MY_APP;` in `tutorial-host.component.ts`,
   or add a sibling host with the same template.
4. **Route and tab.** Add `{ path: 'my-app', component: MyAppHostComponent }` to the `tabs`
   children in `tabs-routing.module.ts`, plus `children: MY_APP_CONTENT_ROUTES` for a
   multi-page app. Add `{ id: 'my-app', path: '/tabs/my-app', label: 'My app', icon: '…' }` to
   `tabs` in `tabs.page.ts`. If you replace `example`, update the Home CTA.
5. **Wallet and backend.** Inject the capabilities above, submit through `SubmissionController`,
   and call the backend as in "Calling your smart-app".
6. **Verify** from `ionic-dapp/` (lanes and symptoms: `docs/ai/testing.md`):

   ```bash
   npm run build                                         # AOT gate; never a bare `ng build` (prebuild creates environment.prod.ts)
   npm test -- --watch=false --browsers=ChromeHeadless   # karma (needs CHROME_BIN)
   npm run test:vitest                                   # App Host conformance, wallet engine, smart-app auth
   npm start                                             # open your tab on http://localhost:8105
   ```

   Unit specs stub templates, so check the live tab: it renders inside the outlet, and a submit
   reaches the wallet.

The `add-widget` skill is the checklist over this section. The running app's **Example** tab is
the tutorial widget.

## Graduating into the wallet

To ship the same widget inside the HSuite wallet, deliver it as a content package plus a
`HsuiteWidget` manifest: `docs/ai/wallet-handoff.md`, checklist in the `package-for-wallet` skill.
