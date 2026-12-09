import { Injectable, Logger } from '@nestjs/common';
import {
  PublishedRule,
  RuleType,
  ValidatorRules,
  ValidatorRulesSchema,
} from './rules.dto';

/**
 * In-memory Rules store for fork-and-run mode.
 *
 * Mirrors the dual-implementation pattern used by `BaasStoreService` — when
 * the SDK-backed `RulesService` reports `isClusterMode() === false`, the
 * controller routes to this store so the frontend's Rules tab still
 * round-trips against a real HTTP backend with no cluster credentials.
 *
 * Records are keyed by `ruleRef.consensusTimestamp` (synthesised as
 * `local_<epochMs>` on publish). Owner-scope is collapsed to `'anonymous'`
 * since in-memory mode has no auth surface.
 *
 * There is deliberately no `simulate` here: a verdict needs the platform's
 * canonical evaluator, so `POST /rules/simulate` answers 503 without a cluster
 * (see `RulesController.simulate`).
 */
@Injectable()
export class RulesStoreService {
  private readonly logger = new Logger(RulesStoreService.name);
  private readonly rules = new Map<string, PublishedRule>();

  publish(rule: ValidatorRules, owner: string = 'anonymous'): PublishedRule {
    // Sanity-check via Zod; throw a clean Error the controller surfaces as 400.
    const parsed = ValidatorRulesSchema.safeParse(rule);
    if (!parsed.success) {
      throw new Error(`invalid rule: ${parsed.error.message}`);
    }
    const consensusTimestamp = `local_${Date.now()}_${this.rules.size}`;
    const record: PublishedRule = {
      ruleRef: { chain: 'hedera', topicId: '0.0.0', consensusTimestamp },
      rule: parsed.data,
      publishedAt: new Date().toISOString(),
      owner,
    };
    this.rules.set(consensusTimestamp, record);
    this.logger.debug(`rules.publish ${rule.type} → ${consensusTimestamp}`);
    return record;
  }

  list(type?: RuleType): PublishedRule[] {
    const all = Array.from(this.rules.values());
    return type ? all.filter((r) => r.rule.type === type) : all;
  }

  findOne(consensusTimestamp: string): PublishedRule | undefined {
    return this.rules.get(consensusTimestamp);
  }
}
