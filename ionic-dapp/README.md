# Native Connect Boilerplate — dApp

An Ionic/Angular shell with wallet connect, theming, navigation and the App Host already wired.
Clone it, drop in your own app as a hosted widget, and ship. It pairs with the `smart-app/`
backend in this repo.

## Run it

This app installs standalone with npm. It is deliberately **not** a pnpm workspace member.

```bash
npm ci --legacy-peer-deps   # committed lockfile; the flag is required
npm start                   # → http://localhost:8105
```

Use `npm ci`, not `npm install`. A plain install can drift the `@hsuite/native-connect-*`
versions and break the build. The pin rule is the "move together" invariant in `../AGENTS.md`.

The app boots and browses with nothing else running. Two optional companions:

| Companion | Port | Needed for |
|---|---|---|
| `../smart-app` (`npm run dev`) | 3005 | Customer sign-in and every smart-app call (database, rules, …) |
| HSuite wallet | 8100 | Only a local wallet instance (hsuite-native-connect repo). By default the dApp uses `https://wallet.hsuite.app`. |

Without a wallet the shell renders normally, and the navbar's wallet button offers connect.

## Configuration

- `src/environments/environment.ts` is what `npm start` uses: wallet URL, `smartAppUrl`
  (`http://localhost:3005`), network, RPC origins, Nostr relays.
- **WalletConnect / Reown project id.** Create a free project at <https://cloud.reown.com>, add
  your dev and production origins to its allow-list, and put its id in `walletConnectProjectId` in
  `src/environments/environment.ts` (and in `environment.prod.ts` for production). Until you do,
  WalletConnect wallets (e.g. HashPack) can't pair; HSuite Native Connect still works.
- Production: `npm run build` copies `environment.prod.example.ts` to the gitignored
  `environment.prod.ts` on first run. Replace every `REPLACE_BEFORE_DEPLOY:` value, or the built
  app refuses to boot (`src/main.ts` checks `walletConnectProjectId` and `smartAppUrl`).

## Build and test

`npm run build` (never a bare `ng build`), karma and `npm run test:vitest`. Lanes and
symptoms: `../docs/ai/testing.md`.

## Add your app

Follow `../docs/ai/widget-host.md` ("Add your app"). To ship it inside the HSuite wallet as well:
`../docs/ai/wallet-handoff.md`.

## License

MIT + NO CLAUDE (MITNC-1.0), see [`../LICENSE`](../LICENSE). The `@hsuite/native-connect-*` packages it depends on
are published on npm as PolyForm-Noncommercial-1.0.0; check their current license before you ship
a commercial app.
