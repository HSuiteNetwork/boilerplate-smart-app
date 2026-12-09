import { Controller, Get, Post, Param, Body, UsePipes } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiBearerAuth } from '@nestjs/swagger';
import { AppOwnerOnly } from '../../auth/app-owner-only';
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';
import { TransfersService } from './transfers.service';
import { TransferSchema, type TransferDto } from './transfers.schemas';

@Controller('api/transfers')
@ApiTags('transfers')
@ApiBearerAuth('jwt')
export class TransfersController {
  constructor(private readonly transfersService: TransfersService) {}

  // App owner only: the transfer goes straight to the
  // validator with the app's own `VALIDATOR_API_KEY` and a caller-chosen `from`,
  // naming no customer — served to any customer it would move funds as the app.
  // The reads below are public ledger data.
  @Post()
  @AppOwnerOnly()
  @UsePipes(new ZodValidationPipe(TransferSchema))
  @ApiOperation({ summary: 'Execute a transfer (app owner only)' })
  @ApiResponse({ status: 201, description: 'Transfer executed' })
  async execute(@Body() dto: TransferDto) {
    return this.transfersService.execute(dto);
  }

  @Get(':chain/:txId')
  @ApiOperation({ summary: 'Get transaction details' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'txId', description: 'Transaction identifier' })
  @ApiResponse({ status: 200, description: 'Transaction details' })
  async getTransaction(@Param('chain') chain: string, @Param('txId') txId: string) {
    return this.transfersService.getTransaction(chain, txId);
  }

  @Get(':chain/:txId/receipt')
  @ApiOperation({ summary: 'Get transaction receipt' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'txId', description: 'Transaction identifier' })
  @ApiResponse({ status: 200, description: 'Transaction receipt' })
  async getReceipt(@Param('chain') chain: string, @Param('txId') txId: string) {
    return this.transfersService.getReceipt(chain, txId);
  }
}
