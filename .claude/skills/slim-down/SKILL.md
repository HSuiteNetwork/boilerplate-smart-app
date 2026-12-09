---
name: slim-down
description: Use when asked to remove the chain-ops example plane (accounts / tokens / transfers), a plane you added yourself, or to "strip the demos". Ordered removal with a gate.
---

# Slim-down: remove a plane safely

A checklist. The knowledge lives in two docs; don't improvise removals:

- **What is example vs scaffold:** `docs/ai/architecture-map.md` (a category per module)
- **How to remove chain-ops:** `docs/ai/slim-down.md` (the steps, the specs to trim, the couplings)

## Checklist

1. **Inventory.** Pin down what the user wants gone. The only shipped removable plane is
   chain-ops; everything else is core scaffold. If they say "remove the demos", confirm that
   means chain-ops.
2. **Check the category.** If the user names something `core-scaffold` in
   `docs/ai/architecture-map.md` or an invariant in `AGENTS.md`, stop and explain why it stays,
   even if it looks unused.
3. **One plane per change.** Never batch removals: a compile error from one hides the coupling
   you missed in another.
4. **Follow `docs/ai/slim-down.md` step by step**, including the specs to trim (not only the
   plane's own controller specs). If the code has drifted from
   the doc, re-verify with grep; the code wins.
5. **Gate** with `docs/ai/testing.md` §7, backend half for chain-ops. Don't start another
   removal until it is green.
6. **Wrap up.** Grep `smart-app/src` and `smart-app/test` for anything that still imports what
   you deleted, then report what was removed and that the gate is green.
