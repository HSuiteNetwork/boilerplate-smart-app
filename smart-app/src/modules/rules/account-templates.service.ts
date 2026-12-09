import { Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';
import { SupportedChain } from '../../common/interfaces/chain-support.interface';
import { RulesService } from './rules.service';
import { RulesStoreService } from './rules-store.service';
import { PublishedRule } from './rules.dto';
import { RuleTemplateGalleryService } from './rule-template-gallery.service';
import { ACCOUNT_TEMPLATES, AccountTemplateDef, AccountTemplateId } from './account-templates';

/** The marker tag every enriched, native-token-named v4 template carries. */
const TEMPLATE_V4_TAG = 'showcase-template-v4';

/**
 * A published template = the canonical record + its onboarding metadata,
 * RESOLVED for the caller's ledger. `summary`/`testActions` are the built
 * (native-token-named) values, not the per-chain factories on AccountTemplateDef.
 */
export type PublishedAccountTemplate = PublishedRule & {
  templateId: AccountTemplateId;
  label: string;
  emoji: string;
  summary: string;
  securityMode: 'partial' | 'full';
  testActions: ReturnType<AccountTemplateDef['testActions']>;
};

/**
 * Publishes the 4 onboarding account-rule templates ONCE and reuses them.
 *
 * A thin subclass of {@link RuleTemplateGalleryService} — the shared
 * publish/cache/persist machinery (and the rationale for the two layers of
 * reuse + native-token awareness) lives in the base. This class supplies only
 * the account-specific seams: the registry, the marker tag, the rule type, the
 * persistence filename, and the per-record `decorate` projection.
 *
 * Cluster mode publishes the gallery at BOOT, as the app's own write — never
 * inside a customer's `GET /rules/templates`, where the SDK refuses a
 * platform-paid write relayed for the caller (see
 * {@link RuleTemplateGalleryService.listPublished}). The boot publish is
 * fire-and-forget and NEVER throws: a failure is retried off the boot path with
 * a capped exponential backoff until it lands (the host may still be warming
 * when the app boots, or the app may not have authenticated yet), and until
 * then the customer GET is a 503. A retry never publishes a template that
 * already landed (the base records each one at once), so a template that keeps
 * failing costs one refused request per retry — never a duplicate paid write.
 *
 * Open mode (`isOpenMode`: no credentials) publishes lazily into the in-memory
 * store on the first `GET /rules/templates` (fork-and-run parity).
 */
@Injectable()
export class AccountTemplatesService
  extends RuleTemplateGalleryService<AccountTemplateDef, PublishedAccountTemplate>
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  /** Delay before the first boot-publish retry; it doubles on each failure. */
  static readonly BOOT_PUBLISH_RETRY_MS = 15_000;
  /** Cap on the retry delay: a long outage is retried every 5 minutes, never given up on. */
  static readonly BOOT_PUBLISH_RETRY_MAX_MS = 300_000;

  private readonly retryTimers = new Set<NodeJS.Timeout>();
  /** Set on shutdown: an attempt still in flight then schedules nothing. */
  private stopped = false;

  constructor(rules: RulesService, store: RulesStoreService, @Optional() persistPath?: string) {
    super(rules, store, persistPath);
  }

  /**
   * Publish the XRPL and Hedera galleries as the app, outside any request.
   * Returns at once: boot never waits on (or fails because of) the cluster.
   * Runs whenever the app holds credentials — also when its boot auth failed:
   * the attempts are then 503s until it authenticates, and the next one lands.
   */
  onApplicationBootstrap(): void {
    if (this.rules.isOpenMode()) return;
    for (const chain of [SupportedChain.XRPL, SupportedChain.HEDERA]) {
      void this.bootPublish(chain, 1);
    }
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    for (const timer of this.retryTimers) clearTimeout(timer);
    this.retryTimers.clear();
  }

  /** The delay before retry `attempt + 1`: doubling from the base, capped. */
  static bootRetryDelayMs(attempt: number): number {
    const { BOOT_PUBLISH_RETRY_MS: base, BOOT_PUBLISH_RETRY_MAX_MS: max } = AccountTemplatesService;
    return Math.min(base * 2 ** Math.min(attempt - 1, 16), max);
  }

  /**
   * One boot-publish attempt; a failure schedules the next (unref'd, cleared on
   * shutdown). It never gives up: once the host answers, the gallery lands and
   * the customer GET is served without a restart.
   */
  async bootPublish(chain: SupportedChain, attempt: number): Promise<void> {
    try {
      await this.ensurePublished(chain);
    } catch (err) {
      if (this.stopped) return;
      const delay = AccountTemplatesService.bootRetryDelayMs(attempt);
      this.logger.warn(
        `boot publish of the ${chain} account-template gallery failed (${(err as Error).message}) — ` +
          `retry ${attempt + 1} in ${delay / 1000}s; GET /rules/templates is 503 until it lands`,
      );
      const timer = setTimeout(() => {
        this.retryTimers.delete(timer);
        void this.bootPublish(chain, attempt + 1);
      }, delay);
      timer.unref();
      this.retryTimers.add(timer);
    }
  }

  protected get defs(): AccountTemplateDef[] {
    return ACCOUNT_TEMPLATES;
  }

  protected get markerTag(): string {
    return TEMPLATE_V4_TAG;
  }

  protected get ruleType(): 'account' {
    return 'account';
  }

  protected get persistBaseName(): string {
    return '.account-templates.json';
  }

  protected decorate(
    def: AccountTemplateDef,
    rec: PublishedRule,
    chain: SupportedChain,
  ): PublishedAccountTemplate {
    const rule = def.build(chain);
    return {
      ...rec,
      // publish/list may omit the rule body on the cluster path; the built rule IS
      // the canonical template body for display, so always attach it.
      rule,
      templateId: def.id,
      label: def.label,
      emoji: def.emoji,
      summary: def.summary(chain),
      securityMode: (rule as any).defaultSecurity ?? 'full',
      testActions: def.testActions(chain),
    };
  }
}
