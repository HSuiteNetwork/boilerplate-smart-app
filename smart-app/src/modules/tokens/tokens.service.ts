import { Injectable, Logger } from '@nestjs/common';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import { BaasService } from '../../services/baas.service';
import { requireProduct } from '../../common/create-outcome';
import type { CreateTokenDto, MintTokenDto, BurnTokenDto } from './tokens.schemas';

type ChainType = 'hedera' | 'xrpl' | 'polkadot' | 'solana';

@Injectable()
export class TokensService {
  private readonly logger = new Logger(TokensService.name);

  constructor(
    private readonly smartEngine: SmartEngineService,
    private readonly baas: BaasService,
  ) {}

  async create(dto: CreateTokenDto) {
    this.logger.log(`Creating ${dto.type} token "${dto.name}" on ${dto.chain}`);

    // Decentralized path: when registered against a cluster, mint the token as
    // a rule-governed entity. Token keys (supply/admin) are the per-entity DKG
    // multisig — NOT the operator pubkey — so issuance is threshold-signed and
    // governed by the published rule, not custodial.
    //
    // Payer-funded with the app as payer (an app-owner route), as for
    // `POST /api/accounts`. The chain check runs before the rule publish so a
    // chain the app cannot pay on costs nothing. Waited like the account
    // create: narrow the SDK's union with `requireProduct`.
    if (this.baas.isRegistered()) {
      const funding = this.baas.appPaidCreateFunding(dto.chain, 'token');
      const ruleRef = await this.baas.getOrPublishRuleRef('token');
      return requireProduct(
        await this.baas.getBaasClient()!.entities.createToken({
          chain: dto.chain,
          name: dto.name,
          symbol: dto.symbol,
          decimals: dto.decimals,
          initialSupply: dto.initialSupply,
          ruleRef,
          ...funding,
        }),
      );
    }

    // Fallback: operator-signed custodial create via the validator's
    // /api/v3/tokens endpoint (centralized). Only reached when no cluster
    // subscription is configured (zero-cred local boot).
    const client = this.smartEngine.getClient();
    const capabilities = {
      pausable: dto.capabilities?.pausable ?? false,
      restrictable: dto.capabilities?.restrictable ?? false,
      compliant: dto.capabilities?.compliant ?? false,
      wipeable: dto.capabilities?.wipeable ?? false,
      mintable: dto.capabilities?.mintable ?? true,
      burnable: dto.capabilities?.burnable ?? true,
      transferable: dto.capabilities?.transferable ?? true,
    };
    return client.createToken({
      chain: dto.chain,
      name: dto.name,
      symbol: dto.symbol,
      decimals: dto.decimals,
      initialSupply: dto.initialSupply,
      type: dto.type,
      treasury: dto.treasury,
      capabilities,
      validatorTimestamp: dto.validatorTimestamp,
      validatorTopicId: dto.validatorTopicId,
      immutable: dto.immutable,
      metadata: dto.metadata,
    });
  }

  async getInfo(chain: string, tokenId: string) {
    this.logger.log(`Getting token info for ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.getTokenInfo(chain, tokenId);
  }

  async mint(chain: string, tokenId: string, dto: MintTokenDto) {
    this.logger.log(`Minting token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.mintToken({
      chain: chain as ChainType,
      tokenId,
      amount: dto.amount,
      metadata: dto.metadata,
    });
  }

  async burn(chain: string, tokenId: string, dto: BurnTokenDto) {
    this.logger.log(`Burning token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.burnToken({
      chain: chain as ChainType,
      tokenId,
      amount: dto.amount,
    });
  }

  async pause(chain: string, tokenId: string) {
    this.logger.log(`Pausing token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.pauseToken({ chain: chain as ChainType, tokenId });
  }

  async unpause(chain: string, tokenId: string) {
    this.logger.log(`Unpausing token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.unpauseToken({ chain: chain as ChainType, tokenId });
  }

  async freeze(chain: string, tokenId: string, accountId: string) {
    this.logger.log(`Freezing account ${accountId} for token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.restrictAccount({ chain: chain as ChainType, tokenId, accountId });
  }

  async unfreeze(chain: string, tokenId: string, accountId: string) {
    this.logger.log(`Unfreezing account ${accountId} for token ${tokenId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.unrestrictAccount({ chain: chain as ChainType, tokenId, accountId });
  }

  async enableKyc(chain: string, tokenId: string, accountId: string) {
    this.logger.log(`Enabling KYC for account ${accountId} on token ${tokenId} (${chain})`);
    const client = this.smartEngine.getClient();
    return client.enableCompliance({ chain: chain as ChainType, tokenId, accountId });
  }

  async disableKyc(chain: string, tokenId: string, accountId: string) {
    this.logger.log(`Disabling KYC for account ${accountId} on token ${tokenId} (${chain})`);
    const client = this.smartEngine.getClient();
    return client.disableCompliance({ chain: chain as ChainType, tokenId, accountId });
  }

  async wipe(chain: string, tokenId: string, accountId: string, amount: string) {
    this.logger.log(`Wiping ${amount} of token ${tokenId} from account ${accountId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.wipeFromAccount({ chain: chain as ChainType, tokenId, accountId, amount });
  }
}
