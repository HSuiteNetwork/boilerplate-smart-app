import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { BaasClient } from '@hsuite/smart-engines-sdk';
import { BaasService } from '../../services/baas.service';
import {
  PublishedRule,
  RuleType,
  SimulationResult,
  ValidatorRules,
} from './rules.dto';

/**
 * SDK-backed Rules service.
 *
 * Wraps the `BaasClient.rules.*` surface via the shared `BaasService` so
 * authentication state is shared with the rest of the BaaS surface. When the
 * SDK rules surface is unavailable, methods throw `ServiceUnavailableException`
 * so callers can fall back to `RulesStoreService`.
 *
 * Every call here is the APP's own, on the bare app client, and none touches a
 * customer's data (each site says why). Rules are public by design — they are
 * published on HCS and the host's rule GET routes are public — and the rules
 * path is not a customer-scoped plane, so the SDK forwards no customer on it
 * even inside a request. `publish` is served only to the app owner
 * (`@AppOwnerOnly()`) or run at boot.
 */
@Injectable()
export class RulesService {
  private readonly logger = new Logger(RulesService.name);

  constructor(private readonly baas: BaasService) {}

  /** Cluster-mode availability gate. */
  isClusterMode(): boolean {
    if (!this.baas.isRegistered()) return false;
    const client = this.baas.getBaasClient();
    return Boolean(client?.rules);
  }

  /**
   * The zero-credential sandbox (`BaasService.isOpenMode`): only then may a
   * caller fall back to the in-memory store. Not cluster mode and not open
   * mode = credentials configured but not authenticated yet.
   */
  isOpenMode(): boolean {
    return this.baas.isOpenMode();
  }

  /** Boundary cast helpers: app DTOs and SDK types are structurally similar but not identical. */
  private toSdk<T>(value: unknown): T {
    return value as T;
  }

  private fromSdk<T>(value: unknown): T {
    return value as T;
  }

  /** Return the typed SDK rules sub-client, throwing if unavailable. */
  private getRulesClient(): BaasClient['rules'] {
    if (!this.isClusterMode()) {
      throw new ServiceUnavailableException(
        'SDK rules surface not available; falling back to in-memory store',
      );
    }
    return this.baas.getBaasClient()!.rules as BaasClient['rules'];
  }

  async publish(rule: ValidatorRules): Promise<PublishedRule> {
    try {
      // App-owned write: the app's own rule, platform-paid — reached only from an
      // @AppOwnerOnly() route or the boot publish, never for a customer.
      return this.fromSdk<PublishedRule>(await this.getRulesClient().publish(rule));
    } catch (error) {
      this.logger.warn(`rules.publish error: ${(error as Error).message}`);
      throw error;
    }
  }

  async list(type?: RuleType): Promise<PublishedRule[]> {
    try {
      // App-owned read: the rules THIS APP published (its template gallery) —
      // public HCS data, not a customer's.
      const result = await this.getRulesClient().listByOwner(type ? { type } : undefined);
      return this.fromSdk<PublishedRule[]>(result.rules ?? []);
    } catch (error) {
      this.logger.warn(`rules.list error: ${(error as Error).message}`);
      throw error;
    }
  }

  async findOne(consensusTimestamp: string): Promise<PublishedRule | null> {
    try {
      // Public read: one published rule by its HCS timestamp — public by design,
      // the same for every caller.
      return this.fromSdk<PublishedRule | null>(await this.getRulesClient().get(consensusTimestamp));
    } catch (error) {
      this.logger.warn(`rules.get error: ${(error as Error).message}`);
      throw error;
    }
  }

  async simulate(args: {
    ruleRef?: { chain: string; topicId: string; consensusTimestamp: string };
    rule?: ValidatorRules;
    action: string;
    context: Record<string, unknown>;
  }): Promise<SimulationResult> {
    try {
      // Stateless dry run of a (public) rule against the caller-supplied context:
      // nothing is read from or written to any customer's data.
      return await this.getRulesClient().simulate(this.toSdk(args));
    } catch (error) {
      this.logger.warn(`rules.simulate error: ${(error as Error).message}`);
      throw error;
    }
  }
}
