import { Injectable, Logger } from '@nestjs/common';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import type { TransferDto } from './transfers.schemas';

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(private readonly smartEngine: SmartEngineService) {}

  async execute(dto: TransferDto) {
    this.logger.log(`Executing transfer on ${dto.chain}: ${dto.amount} to ${dto.to}`);
    const client = this.smartEngine.getClient();
    return client.transfer({
      chain: dto.chain,
      from: dto.from,
      to: dto.to,
      amount: dto.amount,
      tokenId: dto.tokenId,
      memo: dto.memo,
      metadata: dto.metadata,
    });
  }

  async getTransaction(chain: string, txId: string) {
    this.logger.log(`Getting transaction ${txId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.getTransaction(chain, txId);
  }

  async getReceipt(chain: string, txId: string) {
    this.logger.log(`Getting receipt for ${txId} on ${chain}`);
    const client = this.smartEngine.getClient();
    return client.getTransactionReceipt(chain, txId);
  }
}
