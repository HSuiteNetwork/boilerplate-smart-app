import { Controller, Get, Post, Param, Body, UsePipes } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiParam, ApiBearerAuth } from '@nestjs/swagger';
import { AppOwnerOnly } from '../../auth/app-owner-only';
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';
import { TokensService } from './tokens.service';
import {
  CreateTokenSchema,
  MintTokenSchema,
  BurnTokenSchema,
  TokenAccountActionSchema,
  WipeTokenSchema,
  type CreateTokenDto,
  type MintTokenDto,
  type BurnTokenDto,
  type TokenAccountActionDto,
  type WipeTokenDto,
} from './tokens.schemas';

/**
 * Token operations. Every WRITE here acts with the app's own authority, so it is
 * the app owner's only: create is the platform-paid
 * `entities.createToken` of an app-owned token, and mint / burn / pause /
 * unpause / freeze / unfreeze / KYC / wipe go straight to the validator with
 * the app's `VALIDATOR_API_KEY` (`SmartEngineService`), naming no customer. Served
 * to any customer they would let anyone mint, freeze or wipe as the app. The
 * read (`GET :chain/:tokenId`) is public ledger data.
 */
@Controller('api/tokens')
@ApiTags('tokens')
@ApiBearerAuth('jwt')
export class TokensController {
  constructor(private readonly tokensService: TokensService) {}

  // App owner only — the same decision as
  // `POST /api/accounts`: in cluster mode this is the platform-paid single-shot
  // `entities.createToken` of an APP-OWNED token, plus the app's own rule
  // publish, so it is the app's write and is served to the app's owner. A
  // customer's own token goes through `POST /entities/prepare-token` →
  // `/entities/finalize-token`, which their wallet funds.
  @Post()
  @AppOwnerOnly()
  @UsePipes(new ZodValidationPipe(CreateTokenSchema))
  @ApiOperation({ summary: 'Create a new token (app owner only)' })
  @ApiResponse({ status: 201, description: 'Token created' })
  async create(@Body() dto: CreateTokenDto) {
    return this.tokensService.create(dto);
  }

  @Get(':chain/:tokenId')
  @ApiOperation({ summary: 'Get token info' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Token info' })
  async getInfo(@Param('chain') chain: string, @Param('tokenId') tokenId: string) {
    return this.tokensService.getInfo(chain, tokenId);
  }

  @Post(':chain/:tokenId/mint')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Mint tokens (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Tokens minted' })
  async mint(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(MintTokenSchema)) dto: MintTokenDto
  ) {
    return this.tokensService.mint(chain, tokenId, dto);
  }

  @Post(':chain/:tokenId/burn')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Burn tokens (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Tokens burned' })
  async burn(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(BurnTokenSchema)) dto: BurnTokenDto
  ) {
    return this.tokensService.burn(chain, tokenId, dto);
  }

  @Post(':chain/:tokenId/pause')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Pause token (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Token paused' })
  async pause(@Param('chain') chain: string, @Param('tokenId') tokenId: string) {
    return this.tokensService.pause(chain, tokenId);
  }

  @Post(':chain/:tokenId/unpause')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Unpause token (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Token unpaused' })
  async unpause(@Param('chain') chain: string, @Param('tokenId') tokenId: string) {
    return this.tokensService.unpause(chain, tokenId);
  }

  @Post(':chain/:tokenId/freeze')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Freeze account for token (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Account frozen' })
  async freeze(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(TokenAccountActionSchema))
    dto: TokenAccountActionDto
  ) {
    return this.tokensService.freeze(chain, tokenId, dto.accountId);
  }

  @Post(':chain/:tokenId/unfreeze')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Unfreeze account for token (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Account unfrozen' })
  async unfreeze(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(TokenAccountActionSchema))
    dto: TokenAccountActionDto
  ) {
    return this.tokensService.unfreeze(chain, tokenId, dto.accountId);
  }

  @Post(':chain/:tokenId/kyc/enable')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Enable KYC for account (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'KYC enabled' })
  async enableKyc(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(TokenAccountActionSchema))
    dto: TokenAccountActionDto
  ) {
    return this.tokensService.enableKyc(chain, tokenId, dto.accountId);
  }

  @Post(':chain/:tokenId/kyc/disable')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Disable KYC for account (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'KYC disabled' })
  async disableKyc(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(TokenAccountActionSchema))
    dto: TokenAccountActionDto
  ) {
    return this.tokensService.disableKyc(chain, tokenId, dto.accountId);
  }

  @Post(':chain/:tokenId/wipe')
  @AppOwnerOnly()
  @ApiOperation({ summary: 'Wipe tokens from account (app owner only)' })
  @ApiParam({ name: 'chain', description: 'Blockchain (hedera or xrpl)' })
  @ApiParam({ name: 'tokenId', description: 'Token identifier' })
  @ApiResponse({ status: 200, description: 'Tokens wiped' })
  async wipe(
    @Param('chain') chain: string,
    @Param('tokenId') tokenId: string,
    @Body(new ZodValidationPipe(WipeTokenSchema))
    dto: WipeTokenDto
  ) {
    return this.tokensService.wipe(chain, tokenId, dto.accountId, dto.amount);
  }
}
