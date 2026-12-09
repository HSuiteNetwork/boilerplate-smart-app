import { z } from 'zod';

/**
 * Rules + Entities module DTOs.
 *
 * Mirror the SDK `baas.rules.*` + `baas.entities.*` surfaces. The shapes here
 * are the HTTP wire contract: cluster mode proxies them through
 * `BaasClient.rules.*`; in-memory mode uses `RulesStoreService`.
 *
 * `ValidatorRules` is intentionally permissive at this layer — the cluster runs
 * the canonical validator, so duplicating the full schema here would drift.
 */

export const RuleTypeSchema = z.enum(['token', 'account', 'topic', 'agent']);
export type RuleType = z.infer<typeof RuleTypeSchema>;

export const ValidatorRulesSchema = z
  .object({
    type: RuleTypeSchema,
    version: z.literal('3.0'),
  })
  .catchall(z.unknown());

export type ValidatorRules = z.infer<typeof ValidatorRulesSchema>;

export const PublishRuleSchema = z.object({
  rule: ValidatorRulesSchema,
});

export type PublishRuleDto = z.infer<typeof PublishRuleSchema>;

export const RuleRefSchema = z.object({
  chain: z.string(),
  topicId: z.string(),
  consensusTimestamp: z.string(),
});

export type RuleRef = z.infer<typeof RuleRefSchema>;

export const SimulateRuleSchema = z
  .object({
    ruleRef: RuleRefSchema.optional(),
    rule: ValidatorRulesSchema.optional(),
    action: z.string().min(1),
    context: z.record(z.string(), z.unknown()).default({}),
  })
  .refine((v) => Boolean(v.ruleRef ?? v.rule), {
    message: 'Either ruleRef or rule must be provided',
  });

export type SimulateRuleDto = z.infer<typeof SimulateRuleSchema>;

export type PublishedRule = {
  ruleRef: RuleRef;
  rule: ValidatorRules;
  publishedAt: string;
  owner: string;
};

export type SimulationResult = {
  isValid: boolean;
  reason?: string;
  metadata?: Record<string, unknown>;
};
