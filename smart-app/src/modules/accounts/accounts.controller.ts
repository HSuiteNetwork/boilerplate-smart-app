import { Controller, Get, Post, Param, Body, UsePipes } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiBearerAuth } from '@nestjs/swagger';
import { AppOwnerOnly } from '../../auth/app-owner-only';
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';
import { AccountsService } from './accounts.service';
import { CreateAccountSchema, type CreateAccountDto } from './accounts.schemas';

@Controller('api/accounts')
@ApiTags('accounts')
@ApiBearerAuth('jwt')
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  // App owner only. In cluster mode this mints an
  // APP-OWNED account (the host keeps a token / account / topic the app's even
  // when the app vouches for a customer) via the platform-paid single-shot
  // `entities.createAccount`, plus the app's own template-rule publish. That is
  // the app's write, paid for on the app's behalf — so it is served to the
  // app's owner, not relayed for any customer. A customer creates an account
  // they own and pay for through `POST /entities/prepare-account` →
  // `/entities/finalize-account`. A fork that WANTS to pay for its customers'
  // creates makes that decision explicitly: forward the customer and pass
  // `{ sponsorCustomerWrite: true }` per call.
  @Post()
  @AppOwnerOnly()
  @UsePipes(new ZodValidationPipe(CreateAccountSchema))
  @ApiOperation({ summary: 'Create a new account (app owner only)' })
  @ApiResponse({ status: 201, description: 'Account created' })
  async create(@Body() dto: CreateAccountDto) {
    return this.accountsService.create(dto);
  }

  @Get(':chain/:accountId')
  @ApiOperation({ summary: 'Get account info' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'accountId', description: 'Account identifier' })
  @ApiResponse({ status: 200, description: 'Account info' })
  async getInfo(@Param('chain') chain: string, @Param('accountId') accountId: string) {
    return this.accountsService.getInfo(chain, accountId);
  }

  @Get(':chain/:accountId/balance')
  @ApiOperation({ summary: 'Get account balance' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'accountId', description: 'Account identifier' })
  @ApiResponse({ status: 200, description: 'Account balance' })
  async getBalance(@Param('chain') chain: string, @Param('accountId') accountId: string) {
    return this.accountsService.getBalance(chain, accountId);
  }
}
