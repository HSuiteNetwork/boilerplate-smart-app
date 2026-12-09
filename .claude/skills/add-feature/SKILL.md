---
name: add-feature
description: Use when adding a backend endpoint or module to smart-app — follow the golden-path recipe in docs/ai/extend.md (dual-mode: SDK service + in-memory store) instead of generic NestJS patterns. For a frontend tab/widget, use the add-widget skill instead.
---

# Add a feature (backend)

**Read `docs/ai/extend.md` Recipe A in full first.** This skill is the checklist over it. For a
frontend tab or widget, use the `add-widget` skill and `docs/ai/widget-host.md` instead.

## Checklist (extend.md Recipe A)

- [ ] **A1.** `smart-app/src/modules/<name>/` with the six-file layout; zod-first DTOs and
      `ZodValidationPipe` (`@Body(new ZodValidationPipe(...))` on handlers with a `@Param`).
- [ ] **A2.** Both halves: an SDK service whose customer calls go through
      `this.baas.forCustomer(customerToken)`, and a `Map`-backed store. The controller dispatches on
      `isClusterMode()`, never on a cluster error. No engines route literals. A platform-paid write
      is `@AppOwnerOnly()` or a deliberate, commented `sponsorCustomerWrite` (`docs/ai/sdk.md`).
- [ ] **A3.** Register the module in `smart-app/src/app.module.ts`, respecting route precedence.
- [ ] **A4.** Routes are guarded by default; add `@Public()` only for genuinely public routes.
- [ ] **A5.** New env vars are optional or defaulted in `EnvSchema`; fail at request time.
- [ ] **A6.** A dual-path spec modeled on `smart-app/src/__tests__/services/baas.controller.test.ts`.
- [ ] **A7.** The backend gate in `docs/ai/testing.md`, then `curl` your route.
- [ ] **UI?** Mount it as a widget with the `add-widget` skill; finish with `run-and-verify`.

## Invariants most often violated here

The `AGENTS.md` invariants are the list. The ones this skill trips most: "Declaration order is
route precedence", "The in-memory stores are the product", "SDK-only", "The customer token is
opaque", "Cluster env vars are `.optional()`".
