import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { SupportedChain } from '../../common/interfaces/chain-support.interface';
import { RulesService } from './rules.service';
import { RulesStoreService } from './rules-store.service';
import { PublishedRule, RuleRef, RuleType, ValidatorRules } from './rules.dto';

/**
 * Minimal template-definition shape the gallery base needs to publish, reuse,
 * and decorate a record. Concrete galleries add their own fields; the base only
 * touches these four.
 */
export interface RuleTemplateDef<TId extends string = string> {
  id: TId;
  /** The ledger's rule body; its `metadata.tags` MUST carry the marker, the id and `chain:<chain>`. */
  build: (chain: SupportedChain) => ValidatorRules;
}

/**
 * Shared publish/cache/persist machinery for the account-rule template
 * galleries. The account gallery and the agent-rule gallery were previously
 * duplicated; this generic base owns the common logic, while subclasses supply
 * the def/published types, registry array, marker tag, rule type, persistence
 * filename, and per-record `decorate` projection.
 *
 * Cluster mode. A published ruleRef is permanent and each publish is a
 * platform-paid write, so a template is published ONCE per ledger, ever:
 *   - Every template that lands is recorded at once (in process, and in the
 *     per-ledger file on disk), so neither a retry after a partial failure nor
 *     a restart publishes it again — only the templates still missing.
 *   - The host is not asked what is already there: the SDK's `listByOwner`
 *     sends no owner, for which the host lists nothing (smart-host
 *     `rules.controller.ts` `list()`: no `owner` → `{ rules: [] }`), and even
 *     an owner query returns registry metadata without rule bodies or tags
 *     (`rules.service.ts` `listByOwner`), so there is nothing to match a
 *     template against. The recorded refs are the only reuse.
 * The persisted file names its ledger (`{ chain, refs }`) and is ignored
 * otherwise — an older build's flat file included, because a build before
 * the per-ledger reuse fix could have recorded the other ledger's rule in it.
 * So a binding is never served for the wrong ledger, at the cost of ONE
 * republish of the gallery per ledger on the first boot after upgrading. A
 * record counts as landed on the same test as a publish: it carries a
 * `consensusTimestamp`. Persistence is best-effort: a read-only
 * filesystem just means the gallery is published again on the next boot.
 *
 * Open mode publishes into the in-memory store (synthetic `local_*` refs) and
 * reuses what the store already holds, matching on the marker tag, the
 * template id AND the ledger tag (`chain:<chain>`): limits are in each
 * ledger's smallest unit (drops vs tinybars, 6 vs 8 decimals), so a template
 * bound to the other ledger's rule would enforce limits 100x off what it shows.
 *
 * Credentials configured but not authenticated: a 503 — never the in-memory
 * store, whose refs would then be cached as this app's gallery.
 */
export abstract class RuleTemplateGalleryService<
  TDef extends RuleTemplateDef,
  TPublished extends PublishedRule & { templateId: string },
> {
  protected readonly logger = new Logger(this.constructor.name);

  /**
   * Memoised, fully-resolved result, per ledger. An entry is set only once all
   * of that chain's templates have a `ruleRef`; absent until then so
   * partial/failed resolves never cache.
   */
  private readonly cache = new Map<SupportedChain, TPublished[]>();

  /**
   * Cluster records that landed, per ledger and template id: the persisted
   * file's refs (loaded on first use) plus every publish of this process. A
   * template in here is never published again.
   */
  private readonly landed = new Map<SupportedChain, Map<string, PublishedRule>>();

  /** A cluster publish in flight per ledger, shared so two callers never publish the same template twice. */
  private readonly publishing = new Map<SupportedChain, Promise<TPublished[]>>();

  /**
   * Explicit base-path override (DI/tests); when undefined, the path is derived
   * lazily from {@link persistBaseName}. An empty string disables persistence.
   */
  private readonly persistPathOverride?: string;

  constructor(
    protected readonly rules: RulesService,
    protected readonly store: RulesStoreService,
    persistPath?: string,
  ) {
    this.persistPathOverride = persistPath;
  }

  /** Base path for the persisted cluster ruleRefs; the chain is folded into the filename. */
  private get persistPath(): string {
    return this.persistPathOverride ?? join(process.cwd(), this.persistBaseName);
  }

  // --- Subclass seams ------------------------------------------------------

  /** The template registry this gallery publishes (e.g. `ACCOUNT_TEMPLATES`). */
  protected abstract get defs(): TDef[];

  /** The marker tag a record must carry (alongside the template id) to be reused. */
  protected abstract get markerTag(): string;

  /** The rule type passed to the cluster/store list and used in log messages. */
  protected abstract get ruleType(): RuleType;

  /** Default persistence filename (folded per-ledger), e.g. `.account-templates.json`. */
  protected abstract get persistBaseName(): string;

  /** Project a published/loaded record into the gallery's enriched shape. */
  protected abstract decorate(def: TDef, rec: PublishedRule, chain: SupportedChain): TPublished;

  // --- Shared machinery ----------------------------------------------------

  /**
   * Per-ledger persistence file derived from the base path:
   * `.account-templates.json` → `.account-templates.xrpl.json`. Keeps the XRP
   * and HBAR galleries from overwriting each other's refs. An empty base path
   * disables persistence (used in tests).
   */
  private persistPathFor(chain: SupportedChain): string {
    if (!this.persistPath) return '';
    return this.persistPath.replace(/(\.json)?$/i, `.${chain}$1`);
  }

  private tagsOf(rule: unknown): string[] {
    const m = (rule as { metadata?: { tags?: string[] } })?.metadata;
    return m?.tags ?? [];
  }

  /** The cluster records that landed for this ledger, seeded from the persisted file on first use. */
  private landedFor(chain: SupportedChain): Map<string, PublishedRule> {
    let recs = this.landed.get(chain);
    if (!recs) {
      recs = this.loadPersisted(chain);
      this.landed.set(chain, recs);
    }
    return recs;
  }

  /**
   * The refs persisted for this ledger — possibly a partial set. Empty when
   * there is no file, it is unreadable, or it was not written for this ledger
   * (`chain` must match: an older build's flat file carries none).
   */
  private loadPersisted(chain: SupportedChain): Map<string, PublishedRule> {
    const out = new Map<string, PublishedRule>();
    const path = this.persistPathFor(chain);
    if (!path || !existsSync(path)) return out;
    try {
      const file = JSON.parse(readFileSync(path, 'utf8')) as { chain?: unknown; refs?: Partial<Record<string, RuleRef>> };
      if (file.chain !== chain || !file.refs || typeof file.refs !== 'object') {
        this.logger.warn(`ignoring ${path}: not a ${chain} ${this.ruleType} gallery file — publishing the gallery again`);
        return out;
      }
      for (const def of this.defs) {
        const ruleRef = file.refs[def.id];
        if (ruleRef?.consensusTimestamp) {
          out.set(def.id, { ruleRef, rule: undefined as unknown, publishedAt: '', owner: '' } as PublishedRule);
        }
      }
    } catch {
      // unreadable → publish what is missing
    }
    return out;
  }

  /** Best-effort write of the landed refs for the next boot, keyed by ledger. */
  private persist(chain: SupportedChain, recs: Map<string, PublishedRule>): void {
    const path = this.persistPathFor(chain);
    if (!path) return;
    try {
      const refs: Record<string, RuleRef> = {};
      for (const [id, rec] of recs) refs[id] = rec.ruleRef;
      writeFileSync(path, JSON.stringify({ chain, refs }, null, 2));
    } catch (err) {
      this.logger.warn(
        `could not persist ${this.ruleType} template refs (${(err as Error).message}) — will publish again next boot`,
      );
    }
  }

  /**
   * The gallery as a CUSTOMER request may see it: resolve, never publish, in
   * cluster mode.
   *
   * Publishing a rule is a platform-paid write. Inside a customer request the
   * SDK's request context refuses one relayed for that customer unless the app
   * explicitly sponsors it, and this app does not pay for a
   * customer's browse. So the cluster gallery is the app's own write, made
   * outside any request: at boot ({@link AccountTemplatesService}'s bootstrap
   * hook) or on an `@AppOwnerOnly()` route. A customer GET only lists what is
   * already there; a gallery that is not complete yet is a 503, never a
   * publish. Open mode publishes into the in-memory store as before (no
   * engines, nothing paid).
   */
  listPublished(chain: SupportedChain = SupportedChain.XRPL): Promise<TPublished[]> {
    return this.ensurePublished(chain, { publish: !this.rules.isClusterMode() });
  }

  /**
   * Publish (or reuse) the gallery for the given ledger and return the resolved
   * templates. Cluster mode publishes for real; open mode publishes into the
   * in-memory store (stub `local_*` refs) so zero-cred boot still renders.
   *
   * `publish: false` resolves only: a template missing from the cluster is a
   * 503 instead of a publish (see {@link listPublished}). Callers that publish
   * must run outside a customer request (boot, or an app-owner route).
   */
  async ensurePublished(
    chain: SupportedChain = SupportedChain.XRPL,
    opts: { publish?: boolean } = {},
  ): Promise<TPublished[]> {
    const publish = opts.publish ?? true;
    const cached = this.cache.get(chain);
    if (cached) return cached;

    if (this.rules.isClusterMode()) {
      if (!publish) return this.resolveOnCluster(chain, false);
      const running = this.publishing.get(chain);
      if (running) return running;
      const run = this.resolveOnCluster(chain, true).finally(() => this.publishing.delete(chain));
      this.publishing.set(chain, run);
      return run;
    }
    if (!this.rules.isOpenMode()) {
      throw new ServiceUnavailableException(
        `the ${this.ruleType} template gallery for ${chain} is unavailable: this smart-app is not authenticated against the cluster yet`,
      );
    }
    return this.resolveInStore(chain);
  }

  /** Cluster: reuse every template that landed, publish only the missing ones, record each at once. */
  private async resolveOnCluster(chain: SupportedChain, publish: boolean): Promise<TPublished[]> {
    const recs = this.landedFor(chain);
    const out: TPublished[] = [];
    for (const def of this.defs) {
      let rec = recs.get(def.id);
      if (!rec) {
        if (!publish) {
          throw new ServiceUnavailableException(
            `the ${this.ruleType} template gallery for ${chain} is not published yet — the app publishes it at boot; try again shortly`,
          );
        }
        rec = await this.rules.publish(def.build(chain) as never);
        if (!rec?.ruleRef?.consensusTimestamp) {
          throw new Error(`publishing ${this.ruleType} template '${def.id}' (${chain}) returned no ruleRef`);
        }
        recs.set(def.id, rec);
        this.persist(chain, recs);
        this.logger.log(`Published ${this.ruleType} template '${def.id}' (${chain}) → ${rec.ruleRef.consensusTimestamp}`);
      }
      out.push(this.decorate(def, rec, chain));
    }
    this.cache.set(chain, out);
    return out;
  }

  /** Open mode: reuse what the in-memory store holds for this ledger, publish the rest into it. */
  private resolveInStore(chain: SupportedChain): TPublished[] {
    const existing = this.store.list(this.ruleType);
    const chainTag = `chain:${chain}`;
    const out: TPublished[] = [];
    for (const def of this.defs) {
      const found = existing.find((r) => {
        const tags = this.tagsOf(r.rule);
        return tags.includes(this.markerTag) && tags.includes(def.id) && tags.includes(chainTag);
      });
      const rec = found ?? this.store.publish(def.build(chain) as never);
      if (!found) {
        this.logger.log(`Published ${this.ruleType} template '${def.id}' (${chain}) → ${rec.ruleRef.consensusTimestamp}`);
      }
      out.push(this.decorate(def, rec, chain));
    }
    this.cache.set(chain, out);
    return out;
  }
}
