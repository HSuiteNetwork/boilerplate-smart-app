import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import { RuleRef as SdkRuleRef } from '@hsuite/smart-engines-sdk';
import { BaasService } from '../../services/baas.service';
import { requireProduct } from '../../common/create-outcome';
import { AccountTemplatesService } from '../rules/account-templates.service';
import { ACCOUNT_TEMPLATES, AccountTemplateId } from '../rules/account-templates';
import { parseLedger } from '../rules/ledger.util';
import type { CreateAccountDto } from './accounts.schemas';

@Injectable()
export class AccountsService {
  private readonly logger = new Logger(AccountsService.name);

  constructor(
    private readonly smartEngine: SmartEngineService,
    private readonly baas: BaasService,
    private readonly accountTemplates: AccountTemplatesService,
  ) {}

  async create(dto: CreateAccountDto) {
    this.logger.log(`Creating account on ${dto.chain}`);

    // Decentralized path: when the smart-app is registered against a cluster,
    // mint the account as a rule-governed entity under its own per-entity DKG
    // multisig (no operator-custodial keys). The validator collects the
    // threshold signatures; the account's keys are fresh-per-entity multisig.
    //
    // The create is payer-funded and the app is the payer (an app-owner route):
    // the SDK prepares the funding Payment, the app's XRPL key signs it, and the
    // validator submits it. The chain check runs before the rule lookup so a
    // chain the app cannot pay on costs nothing. On xrpl the SDK (12) waits for
    // the prepare, funds, then waits for the execute, so pending / aborted come
    // back as `OperationPendingError` / `OperationAbortedError` (202 / 409).
    if (this.baas.isRegistered()) {
      const funding = this.baas.appPaidCreateFunding(dto.chain, 'account');
      const ruleRef = await this.resolveAccountRuleRef(dto.chain, dto.templateId ?? 'autonomous-treasury');
      return requireProduct(
        await this.baas.getBaasClient()!.entities.createAccount({
          chain: dto.chain,
          ruleRef: ruleRef as SdkRuleRef,
          ...funding,
        }),
      );
    }

    // Fallback: operator-signed custodial create via the validator's
    // /api/v3/accounts endpoint (centralized). Only reached when no cluster
    // subscription is configured (zero-cred local boot).
    const client = this.smartEngine.getClient();
    return client.createAccount({
      chain: dto.chain,
      initialBalance: dto.initialBalance ?? '0',
      publicKey: dto.publicKey,
      memo: dto.memo,
      validatorTimestamp: dto.validatorTimestamp,
      validatorTopicId: dto.validatorTopicId,
      immutable: dto.immutable,
      securityMode: dto.securityMode,
      metadata: dto.metadata,
    });
  }

  /**
   * Resolve a canonical account ruleRef.
   * For xrpl/hedera we reuse the gallery templates (one publish, many accounts).
   * For other chains we fall back to the legacy bare-bones rule until templates
   * are added.
   */
  private async resolveAccountRuleRef(chain: string, templateId: AccountTemplateId) {
    if (chain === 'xrpl' || chain === 'hedera') {
      const ledger = parseLedger(chain);
      const published = await this.accountTemplates.ensurePublished(ledger);
      const match = published.find((t) => t.templateId === templateId);
      if (!match) {
        throw new BadRequestException(
          `unknown account template '${templateId}' — choose one of ` +
            ACCOUNT_TEMPLATES.map((t) => t.id).join(', '),
        );
      }
      this.logger.log(
        `Using account template '${templateId}' (${chain}) → ${match.ruleRef.chain}:${match.ruleRef.topicId}@${match.ruleRef.consensusTimestamp}`,
      );
      return match.ruleRef;
    }
    return this.baas.getOrPublishRuleRef('account');
  }

  async getInfo(chain: string, accountId: string) {
    this.logger.log(`Getting account info for ${accountId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.getAccountInfo(chain, accountId);
  }

  async getBalance(chain: string, accountId: string) {
    this.logger.log(`Getting balance for ${accountId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.getBalance(chain, accountId);
  }
}
