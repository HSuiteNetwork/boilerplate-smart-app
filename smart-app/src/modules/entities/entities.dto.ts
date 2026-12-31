import { z } from 'zod';
import { RuleRef, RuleRefSchema } from '../rules/rules.dto';

/**
 * Entities module DTOs.
 *
 * Mirrors the SDK `baas.entities.*` surface for token, account, topic and agent
 * creation. The shapes here form the HTTP wire contract: cluster
 * mode proxies them through `BaasClient.entities.*`, fallback mode uses
 * `EntitiesStoreService`.
 */

export { RuleRef, RuleRefSchema };

export const EntityTypeSchema = z.enum(['token', 'account', 'topic', 'agent']);
export type EntityType = z.infer<typeof EntityTypeSchema>;

export const ChainSchema = z.enum(['hedera', 'xrpl', 'polkadot', 'solana', 'stellar', 'bitcoin', 'cardano']);
export type Chain = z.infer<typeof ChainSchema>;

export const CreateTokenEntitySchema = z.object({
  chain: ChainSchema,
  name: z.string().min(1).max(100),
  symbol: z.string().min(1).max(32),
  decimals: z.number().int().min(0).max(18).default(8),
  initialSupply: z.string().default('0'),
  ruleRef: RuleRefSchema,
  memo: z.string().optional(),
});
export type CreateTokenEntityDto = z.infer<typeof CreateTokenEntitySchema>;

export const CreateAccountEntitySchema = z.object({
  chain: ChainSchema,
  ruleRef: RuleRefSchema,
  initialBalance: z.string().optional(),
  publicKey: z.string().optional(),
});
export type CreateAccountEntityDto = z.infer<typeof CreateAccountEntitySchema>;

/**
 * Host-resolved security mode for a rule-bound entity. As of smart-engines-sdk
 * 5.1.0 the host derives partial-vs-full from the account's rule
 * (`canonicalRule.defaultSecurity`) and surfaces the resolved value on entity
 * reads — clients no longer send it on create/withdraw.
 */
export const EntitySecurityModeSchema = z.enum(['partial', 'full']);
export type EntitySecurityMode = z.infer<typeof EntitySecurityModeSchema>;

/** Common fields appended to a create DTO for the prepare (end-user-pays) flow. */
export const PrepareCreateEntityBaseSchema = z.object({
  /** Connected end-user wallet address that will fund the entity. */
  payerAccountId: z.string().min(1),
});
export type PrepareCreateEntityBase = z.infer<typeof PrepareCreateEntityBaseSchema>;

/** Body for `POST /entities/prepare-account`. */
export const PrepareCreateAccountSchema = z
  .object({
    chain: ChainSchema,
    ruleRef: RuleRefSchema,
  })
  .merge(PrepareCreateEntityBaseSchema)
  .extend({
    /** App-owner public key used by partial-mode account creation (owner co-sign). */
    appOwnerPublicKey: z.string().optional(),
  });
export type PrepareCreateAccountDto = z.infer<typeof PrepareCreateAccountSchema>;

/** Shared finalize schema for every entity type (account, token, agent). */
export const FinalizeCreateEntitySchema = z.object({
  entityId: z.string().min(1),
  chain: ChainSchema,
  signedFundingBlob: z.string().optional(),
  createTxId: z.string().optional(),
  /** App-owner public key used by partial-mode account creation (owner co-sign). */
  appOwnerPublicKey: z.string().optional(),
});
export type FinalizeCreateEntityDto = z.infer<typeof FinalizeCreateEntitySchema>;

/** Body for `POST /entities/finalize-account`. */
export const FinalizeCreateAccountSchema = FinalizeCreateEntitySchema;
export type FinalizeCreateAccountDto = FinalizeCreateEntityDto;

/** Minimal view of the SDK's `PreparedTransaction` surfaced to the frontend. */
export type PreparedFundingTx = {
  transactionBytes: string;
  transactionId?: string;
};

/** Shared prepared-creation response for every entity type. */
export type PreparedEntityCreation<TPrepared = PreparedFundingTx> = {
  entityId: string;
  chain: string;
  address: string;
  reserveRequirement: string;
  prepared: TPrepared[];
};

/** Response of `POST /entities/prepare-account`. */
export type PreparedAccountCreation = PreparedEntityCreation;

/** Body for `POST /entities/prepare-token`. */
export const PrepareCreateTokenSchema = CreateTokenEntitySchema.merge(PrepareCreateEntityBaseSchema);
export type PrepareCreateTokenDto = z.infer<typeof PrepareCreateTokenSchema>;

/** Body for `POST /entities/finalize-token`. */
export const FinalizeCreateTokenSchema = FinalizeCreateEntitySchema;
export type FinalizeCreateTokenDto = FinalizeCreateEntityDto;

/** Response of `POST /entities/prepare-token`. */
export type PreparedTokenCreation = PreparedEntityCreation;

export const CreateTopicEntitySchema = z.object({
  chain: ChainSchema,
  ruleRef: RuleRefSchema,
  memo: z.string().optional(),
});
export type CreateTopicEntityDto = z.infer<typeof CreateTopicEntitySchema>;

/** Body for `POST /entities/prepare-topic`. */
export const PrepareCreateTopicSchema = CreateTopicEntitySchema.merge(PrepareCreateEntityBaseSchema);
export type PrepareCreateTopicDto = z.infer<typeof PrepareCreateTopicSchema>;

/**
 * The creation intent the CUSTOMER's own wallet signed in the frontend
 * (`signEntityCreateIntent`, `@hsuite/smart-engines-sdk/entity-create-intent`):
 * an app-bound v2 agent intent over the exact rule the agent binds to. The
 * validator refuses an agent create without one, so in
 * cluster mode a customer's agent create without it is a 400 before the host is
 * reached. Optional in the schema only because open mode's in-memory store has
 * no validator to show it to.
 */
export const CreationIntentSchema = z.object({
  message: z.string().min(1).max(4096),
  signature: z.string().min(1).max(1024),
  publicKey: z.string().min(1).max(512).optional(),
});
export type CreationIntent = z.infer<typeof CreationIntentSchema>;

export const CreateAgentEntitySchema = z.object({
  primaryChain: ChainSchema,
  ruleRef: RuleRefSchema,
  name: z.string().min(1).max(100),
  agentType: z.string().optional(),
  creationIntent: CreationIntentSchema.optional(),
});
export type CreateAgentEntityDto = z.infer<typeof CreateAgentEntitySchema>;

/** Body for `POST /entities/prepare-agent`. */
export const PrepareCreateAgentSchema = CreateAgentEntitySchema.merge(PrepareCreateEntityBaseSchema).extend({
  /** Domain rule limits forwarded to `CreateAgentRequest.rulesConfig`. */
  rulesConfig: z.record(z.string(), z.unknown()).optional(),
  /** Agent capabilities forwarded to `CreateAgentRequest.capabilities`. */
  capabilities: z.array(z.string()).optional(),
});
export type PrepareCreateAgentDto = z.infer<typeof PrepareCreateAgentSchema>;

/** Body for `POST /entities/finalize-agent`. */
export const FinalizeCreateAgentSchema = FinalizeCreateEntitySchema;
export type FinalizeCreateAgentDto = FinalizeCreateEntityDto;

/** Response of `POST /entities/prepare-agent`. */
export type PreparedAgentCreation = PreparedEntityCreation;

export type EntityCreationResult = {
  entityId: string;
  chainAccounts: Record<string, string>;
  transactionId?: string;
  /**
   * Executable agent id minted by the two-phase agent create. This is the id
   * `agents.execute` runs against — distinct from `entityId` (the DKG wallet
   * entity). Present only on the agent path.
   */
  agentId?: string;
  /** Lifecycle status echoed by the agent create (e.g. `'active'`). */
  status?: string;
};

export type EntityInfo = {
  entityId: string;
  type: EntityType;
  chain: string;
  chainAccounts: Record<string, string>;
  ruleRef?: RuleRef;
  createdAt?: string;
  metadata?: Record<string, unknown>;
  /** Recorded owner, or undefined for app-created/shared entities. */
  owner?: string;
  /** Executable agent id for agent-type entities. */
  agentId?: string;
  /**
   * Host-resolved security mode for the entity's bound rule
   * (`canonicalRule.defaultSecurity`). Present only when the host surfaces it on
   * the entity read; `undefined` on a host that has not yet upgraded.
   */
  securityMode?: EntitySecurityMode;
};
