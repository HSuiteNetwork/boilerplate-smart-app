# Smart-Agents: how to build "a wallet with a rulebook"

A **Smart-Agent** is an autonomous worker with rule-constrained authority: its own wallet, bound to
a published rule the validators enforce on every action.

> The model can hallucinate. The wallet can't.

Whatever drives the agent (an LLM, a bot) can propose anything. Signing is gated by the rule, so an
action outside it is refused before anything is signed: a `403` with `error: "rule_rejected"`.

**This boilerplate ships no agent plane.** This doc and the `add-agent` skill are how you add one.
Identity tiers, platform-paid writes and the footguns live in `docs/ai/sdk.md`; this doc does not
repeat them.

## What the SDK gives you

- **`AgentsClient`**, reached as `this.baas.forCustomer(customerToken).agents` for a customer's
  agent: `registerWithIntent`, `get`, `list`, `fund`, `trade`, `withdraw`, `execute`, `pause` /
  `resume` / `revoke` / `delete`, `updateRules`, `getEvents`, `getBalances`, `approve` / `reject`.
  Every write is claim-tier; the view sends the claim for you.
- **Chains.** `primaryChain` is required and must be in `AGENT_SYNC_CHAINS` (polkadot,
  bitcoin). The SDK refuses anything else, `xrpl` and `solana` included, before any call. An XRPL agent is created
  through the entities two-phase create instead (`entities.prepareCreateAgent` →
  `executeCreateAgent`), which this app already serves as `POST /entities/prepare-agent` →
  `/entities/finalize-agent`; the customer owns the result.
- **Two rule sets, not one:**

  | | `rulesConfig: AgentRules` | `validatorRules` |
  |---|---|---|
  | What | The agent runtime's config | The published `forAgent()` rule the quorum enforces at the sign gate |
  | Keys | `trade` (`currency`, `issuer`), `offchain.allowedUrls`, `functions.allowedFunctionIds`, `triggers` (`schedule`, `events`) | `actionTypeRestrictions`, `recipientAllowlist`, `tradeLimits`, `approvedPairs`, `cooldown`, `approvalThreshold`, `operationalWindow`, `allocationLimits` |
  | Checked by | `validateAgentRules(rules)`: any other key is refused; `registerWithIntent` and `updateRules` run it | The platform: an agent rule that grants nothing is refused (`docs/ai/sdk.md` "An agent rule must grant what the agent may do") |

  Spending limits (amount caps, cooldown, approval thresholds) live in `validatorRules`, never in
  `rulesConfig`. On XRPL `tradeLimits` and `approvalThreshold` count XRP only, in drops. A token needs
  its own entry, in its own unit: `tradeLimits.assetLimits` (without one it cannot be spent) and
  `approvalThreshold.assetThresholds` (without one each spend needs the owner's approval).
- **The template rule.** `BaasService.getOrPublishAgentRuleRef()`
  (`smart-app/src/services/baas.service.ts`) publishes an inert rule: `transfer` only, to the
  `__deny_all__` sentinel, so every op is denied. Build your own with `Rules.forAgent()` (or start
  from `buildDefaultAgentValidatorRules()`) and grant real action types and recipients.

## Prerequisites for a customer's agent (cluster mode)

1. **The app's owner allows it once:** `deployment.setAgentCreation(appId, 'customers')` from the
   owner session. Until then the host refuses a customer's agent create with 403.
2. **The customer's wallet signs a creation intent** over the exact `validatorRules`, in the frontend:

   ```ts
   import { buildDefaultAgentValidatorRules, signEntityCreateIntent } from '@hsuite/smart-engines-sdk/entity-create-intent';

   const validatorRules = buildDefaultAgentValidatorRules();   // or your Rules.forAgent()…build()
   const { proof } = await signEntityCreateIntent(customerSigner, {
     network, appId, entityType: 'agent', chain: 'polkadot', rule: validatorRules,
   });
   // POST { name, type, primaryChain: 'polkadot', rulesConfig, creationIntent: proof, validatorRules }
   ```

   `customerSigner` is `{ chain, walletAddress, publicKey?, signFn }`. The intent must be
   app-bound (`appId`, `network`), describe an `agent` on the request's `primaryChain`, and sign
   exactly `validatorRules`. Two gaps you must close yourself: the dapp may import only the
   SDK's `/customer-session` entry (`sdk-only-engines-access.spec.ts` refuses any other, so
   allowing `/entity-create-intent` is a deliberate change to that spec), and nothing serves the
   dapp `network` (`EntityCreateIntentParams` in the `.d.ts`).
3. **The app pays for the register** (it is platform-paid), so the call says so:
   `{ sponsorCustomerWrite: true }`, with a comment. A rule the app publishes for a customer as
   their agent rule rides with `rules.publish(rule, { creationIntent, sponsorCustomerWrite: true })`.

## Build it: an `/agents` plane (extend.md Recipe A)

An agent plane is a normal dual-mode backend plane (`docs/ai/extend.md` Recipe A). Mount it at
`/agents`, never `/api/agents`: that prefix is an engines route and fails the SDK-only spec. The
agent-specific parts:

1. **DTOs (`agents.dto.ts`).** Zod schemas:
   - register: `name`, `type` (`trading` | `monitoring` | `analytics` | `custom`), `primaryChain`
     (one of `AGENT_SYNC_CHAINS`), `rulesConfig`, `capabilities?`, plus `creationIntent`
     (`{ message, signature, publicKey? }`) and `validatorRules` from the frontend;
   - fund: `{ chain, amount, tokenId? }`;
   - act (your route, sent as `trade`): `{ chain, baseToken, quoteToken, side: 'buy' | 'sell', amount }`.
     On XRPL the host trades only XRP against `rulesConfig.trade.currency`.
2. **In-memory store (`agents-store.service.ts`): the open-mode gate.** Hold agents in a `Map`. On
   `act`, evaluate the action against the agent's `validatorRules` (allowed action types, recipient
   allowlist, trade limits). **A violation throws `403 rule_rejected` before mutating any state or
   returning a receipt.** Off-cluster there are no signed bytes, so "checked the rule and refused"
   is literally true.
3. **SDK service (`agents.service.ts`).** The cluster path over the customer's view:

   ```ts
   import type { AgentRegistration, AgentTradeRequest, EntityCreateIntentProof } from '@hsuite/smart-engines-sdk';

   @Injectable()
   export class AgentsService {
     constructor(private readonly baas: BaasService) {}

     isClusterMode(): boolean {
       return this.baas.isRegistered();
     }

     register(
       registration: AgentRegistration,              // { name, type, primaryChain, rulesConfig, capabilities? }
       creationIntent: EntityCreateIntentProof,
       validatorRules: Record<string, unknown>,
       customerToken: string | undefined,
     ) {
       return this.baas.forCustomer(customerToken).agents.registerWithIntent(
         registration,
         { creationIntent, validatorRules },          // the only shape a forCustomer view accepts
         { sponsorCustomerWrite: true },              // the app pays for this customer's agent
       );
     }

     act(agentId: string, trade: AgentTradeRequest, customerToken: string | undefined) {
       return this.baas.forCustomer(customerToken).agents.trade(agentId, trade);
     }
   }
   ```

   `registerWithIntent` checks the created `entityId` against the intent and throws on a mismatch;
   stop there. `fund` answers prepared bytes (`transactionBytes`) or a pending approval
   (`isAgentFundPending`). Coins are counted in the smallest unit (drops on XRPL), except `trade` on
   XRPL, which takes XRP as a decimal number. An agent's owner approves an operation above the
   threshold with a signature: `signAgentOperationApproval(signer, pending.approval)`, then
   `agents.approve(agentId, operationId, approval)`. `trade` answers prepared bytes, a pending approval, or a skip
   (`isAgentTradeSkipped`: nothing was signed). A rule denial is the host's `403 rule_rejected`;
   let it propagate. `agents.delete` on the view: its JSDoc says the view sends only the token and
   deletes nothing (404), so pass `{ customerClaim: customerToken }`.
4. **Controller (`agents.controller.ts`).** Dispatch on the mode, never on an error:
   `if (this.agents.isClusterMode()) return this.agents.act(…)` (errors propagate), else the store.
   Never catch a cluster failure and serve the store: it is one namespace shared by every caller.
   **Scope the Zod pipe to the body on any handler with a `@Param`** (`/:id/act`):
   `@Body(new ZodValidationPipe(Schema))`, never `@UsePipes`, which also validates the `:id`
   param, so every request 400s ("expected object, received string"). A jest spec bypasses the HTTP
   pipeline and won't catch it.
5. **Register** `AgentsModule` in `app.module.ts` (`/agents` is a fresh namespace).

## Show it: a widget

Mount a widget through the App Host (`docs/ai/widget-host.md`, `add-widget` skill) that calls your
`/agents` routes with `HttpClient` and renders each action as allowed or `rule_rejected`.

## Verify

Run the `run-and-verify` skill. The assertions that matter:

- a within-rules action → allowed;
- an over-limit or off-list action → **`403 rule_rejected`**;
- balances move **only** for allowed actions.

Boot and `curl` the reject path: green unit tests don't prove the gate, and won't catch the
pipe/param 400 in step 4.

## Keep it honest

- **The gate rejects before it signs or mutates.** A partly-applied rejected action is worse than
  none.
- **The open-mode gate mirrors the published `validatorRules`.** That rule is what the cluster
  enforces; don't let the local check drift from it.
- **Keep it minimal.** Put whatever proposes actions in front of `POST /agents/:id/act`, behind the
  gate. The boundary is the product, not the brain.
