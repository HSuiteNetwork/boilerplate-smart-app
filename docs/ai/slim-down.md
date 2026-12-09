# Slim-down: removing the chain-ops plane

The boilerplate ships one removable plane: **chain-ops** (`/api/accounts`, `/api/tokens`,
`/api/transfers`), kept as a working example of authenticated validator-direct SDK calls.
Everything else is `core-scaffold` (`docs/ai/architecture-map.md`) or an invariant
(`AGENTS.md`). Don't remove those, even if they look unused. If the code has moved since this
was written, re-verify each step with grep; the code wins.

## The gate

Run the gate in `docs/ai/testing.md` §7 after the removal. For chain-ops that means the backend
half: `npm run build`, `npm test`, boot, and the smoke curls, all from `smart-app/`. Do not
remove anything else in the same change: a compile error from one removal hides the coupling
you missed in another.

## Remove chain-ops (accounts / tokens / transfers)

Backend-only. No dapp file calls these routes.

1. **Delete** `smart-app/src/modules/accounts/`, `smart-app/src/modules/tokens/`,
   `smart-app/src/modules/transfers/`.
2. **Edit `smart-app/src/app.module.ts`:** remove the `AccountsModule`, `TokensModule` and
   `TransfersModule` import lines and their entries in `imports:`.
3. **Delete** their controller specs:
   `src/__tests__/modules/{accounts,tokens,transfers}.controller.test.ts`.
4. **Trim** (don't delete) three more specs that import or call chain-ops. They also cover
   rules and entities, so keep their other cases:

   | Spec | What to cut |
   |---|---|
   | `src/__tests__/auth/app-owner-only.test.ts` | The `AccountsController` / `TokensController` / `TransfersController` imports and their `POST /api/accounts`, `/api/tokens/*`, `/api/transfers` rows. Keep the `RulesController` row. |
   | `src/__tests__/customer-forwarding.wire.spec.ts` | The accounts/tokens/transfers controller and service imports, their entries in the test module's `controllers`/`providers`, and the `it.each` rows and cases that call `/api/accounts`, `/api/tokens*`, `/api/transfers`. |
   | `src/__tests__/app-boot.credentialed-unauthenticated.spec.ts` | The `POST /api/tokens/xrpl/TOK/*` and `POST /api/transfers` cases (a removed route answers 404, not the expected 503). |

5. **Keep the guard spec.** `src/__tests__/sdk-only-engines-access.spec.ts` needs more than 40
   non-test `.ts` files in `smart-app/src` (a check that it still scans the app). Removing chain-ops
   leaves about 50, so it stays green. Don't delete the guard.
6. **Optional tidy-up:** `BaasService.appPaidCreateFunding()` and the `accounts`/`tokens`/`transfers`
   Swagger tags in `src/main.ts` have no other consumer.
7. `grep -rn "api/accounts\|api/tokens\|api/transfers\|modules/accounts\|modules/tokens\|modules/transfers" smart-app/src smart-app/test`
   should now return nothing but comments.

**Direction matters.** `AccountsService` imports `AccountTemplatesService`, `ACCOUNT_TEMPLATES`
and `parseLedger` from `src/modules/rules/`. Removing accounts is clean: the account-template
gallery (`GET /rules/templates`) stays in the rules module. Removing the gallery while keeping
accounts breaks the build. Keep `AccountTemplatesController` before `RulesController` in
`rules.module.ts` (`docs/ai/architecture-map.md` §1.2).

**Gate:** backend half (`docs/ai/testing.md` §7).

## A plane you added yourself

Remove it the same way: its own module, store, controller and spec files go together; then fix
the wiring in `app.module.ts`, grep for every import of what you deleted (specs included), and
run the gate. If the plane had a dapp widget, remove the widget in the same change and gate both
halves.
