---
name: add-agent
description: Use when adding a Smart-Agent ("a wallet with a rulebook") — an autonomous worker whose actions are gated by published rules (register → fund → act, with an over-limit/off-list action rejected as 403 rule_rejected before anything is signed). The boilerplate ships no agent app; this scaffolds one.
---

# Add a Smart-Agent

**Read `docs/ai/agents.md` in full first.** This skill is the checklist over it; the facts (chains,
request shapes, rule keys) live there and in `docs/ai/sdk.md`, not here.

## Checklist

- [ ] **1. Prerequisites.** The app's owner has allowed customer agents, the frontend gets the
      customer's wallet to sign the creation intent, and the register is sponsored
      (`docs/ai/agents.md` "Prerequisites").
- [ ] **2. Backend plane at `/agents`** (never `/api/agents`): the six-file layout of the
      `add-feature` skill / `docs/ai/extend.md` Recipe A.
- [ ] **3. DTOs** match the SDK request types (`docs/ai/agents.md` step 1). Grep the `.d.ts` for
      each one.
- [ ] **4. Open-mode gate** in the store mirrors the published `validatorRules` and throws
      `403 rule_rejected` before mutating anything.
- [ ] **5. Cluster path** over `this.baas.forCustomer(customerToken).agents`; register with
      `registerWithIntent`. No raw `Authorization` header, no route literals.
- [ ] **6. Controller** dispatches on `isClusterMode()`, never on a cluster error, and scopes the
      Zod pipe with `@Body(new ZodValidationPipe(Schema))` on every handler with a `@Param`.
- [ ] **7. XRPL agent?** Use the existing `POST /entities/prepare-agent` → `/entities/finalize-agent`,
      not `AgentsClient`.
- [ ] **8. Widget (optional)** via the `add-widget` skill.
- [ ] **9. Verify** with `run-and-verify`, and `curl` the reject path (`docs/ai/agents.md` "Verify").

## Invariants most often violated here

1. The gate rejects before it signs or mutates.
2. The open-mode gate and the cluster enforce the same rule (`validatorRules`), not `rulesConfig`.
3. Keep it minimal: whatever proposes actions sits in front of `POST /agents/:id/act`, behind the
   gate.
