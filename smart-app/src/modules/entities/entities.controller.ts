import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UsePipes,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { CustomerSessionInfo } from '@hsuite/smart-engines-sdk';
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';
import { extractBearer } from '../../common/extract-bearer';
import { EntitiesService } from './entities.service';
import { EntitiesStoreService } from './entities-store.service';
import {
  CreateAccountEntityDto,
  CreateAccountEntitySchema,
  CreateAgentEntityDto,
  CreateAgentEntitySchema,
  CreateTokenEntityDto,
  CreateTokenEntitySchema,
  CreateTopicEntityDto,
  CreateTopicEntitySchema,
  EntityCreationResult,
  EntityInfo,
  EntityType,
  EntityTypeSchema,
  FinalizeCreateAccountDto,
  FinalizeCreateAccountSchema,
  FinalizeCreateAgentDto,
  FinalizeCreateAgentSchema,
  FinalizeCreateEntityDto,
  FinalizeCreateEntitySchema,
  FinalizeCreateTokenDto,
  FinalizeCreateTokenSchema,
  PrepareCreateAccountDto,
  PreparedAccountCreation,
  PrepareCreateAccountSchema,
  PrepareCreateAgentDto,
  PreparedAgentCreation,
  PrepareCreateAgentSchema,
  PrepareCreateTokenDto,
  PreparedEntityCreation,
  PreparedTokenCreation,
  PrepareCreateTokenSchema,
  PrepareCreateTopicDto,
  PrepareCreateTopicSchema,
} from './entities.dto';

/**
 * Entities HTTP controller.
 *
 * Dual-implementation pattern: cluster mode proxies to `BaasClient.entities.*`,
 * otherwise falls back to the in-memory `EntitiesStoreService`.
 */
@ApiTags('entities')
@Controller('entities')
export class EntitiesController {
  constructor(
    private readonly entities: EntitiesService,
    private readonly store: EntitiesStoreService,
  ) {}

  @Post('create-token')
  @UsePipes(new ZodValidationPipe(CreateTokenEntitySchema))
  @ApiOperation({ summary: 'Create a token entity bound to a published rule' })
  @ApiResponse({ status: 201, description: 'Token entity created' })
  async createToken(
    @Body() dto: CreateTokenEntityDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    // The CustomerSessionGuard validated the bearer onto request.customer, so the
    // connected wallet (never the client body) is the trusted owner — in
    // open/pre-login mode customerAddress is undefined → an app-owned/shared entity.
    const owner = request.customer?.customerAddress;
    const customerToken = extractBearer(request.headers?.authorization);
    if (this.entities.isClusterMode()) {
      try {
        return await this.entities.createToken(dto, owner, customerToken);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    return this.store.createToken(dto, owner);
  }

  @Post('create-account')
  @UsePipes(new ZodValidationPipe(CreateAccountEntitySchema))
  @ApiOperation({ summary: 'Create an account entity bound to a published rule' })
  @ApiResponse({ status: 201, description: 'Account entity created' })
  async createAccount(
    @Body() dto: CreateAccountEntityDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    const owner = request.customer?.customerAddress;
    const customerToken = extractBearer(request.headers?.authorization);
    if (this.entities.isClusterMode()) {
      try {
        return await this.entities.createAccount(dto, owner, customerToken);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    return this.store.createAccount(dto, owner);
  }

  @Post('prepare-account')
  @UsePipes(new ZodValidationPipe(PrepareCreateAccountSchema))
  @ApiOperation({
    summary: 'PREPARE an END-USER-pays account creation (returns unsigned funding tx)',
  })
  @ApiResponse({ status: 201, description: 'Prepared funding transaction for the wallet to sign' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async prepareAccount(
    @Body() dto: PrepareCreateAccountDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<PreparedAccountCreation> {
    // Cluster-ONLY. There is no honest in-memory equivalent of a real prepared
    // funding tx — the in-memory store can only mint a synthetic id, which is
    // exactly the fake we are eliminating. So fail honestly when off-cluster.
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'account creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before creating a rule-bound account.',
      );
    }
    return this.entities.prepareCreateAccount(dto, extractBearer(request.headers?.authorization));
  }

  @Post('finalize-account')
  @UsePipes(new ZodValidationPipe(FinalizeCreateAccountSchema))
  @ApiOperation({
    summary: 'FINALIZE an END-USER-pays account creation (relay the signed funding blob)',
  })
  @ApiResponse({ status: 201, description: 'Account finalized on-chain; real identifiers returned' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async finalizeAccount(
    @Body() dto: FinalizeCreateAccountDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'account creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before finalizing a rule-bound account.',
      );
    }
    return this.entities.finalizeCreateAccount(dto, request.customer?.customerAddress, extractBearer(request.headers?.authorization));
  }

  @Post('prepare-token')
  @UsePipes(new ZodValidationPipe(PrepareCreateTokenSchema))
  @ApiOperation({
    summary: 'PREPARE an END-USER-pays token creation (returns unsigned funding tx)',
  })
  @ApiResponse({ status: 201, description: 'Prepared funding transaction for the wallet to sign' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async prepareToken(
    @Body() dto: PrepareCreateTokenDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<PreparedTokenCreation> {
    // Cluster-ONLY, like prepare-account: there is no honest in-memory
    // equivalent of a real prepared funding tx — the in-memory store can only
    // mint a synthetic id, which is exactly the fake we are eliminating. So
    // fail honestly when off-cluster.
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'token creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before creating a rule-bound token.',
      );
    }
    return this.entities.prepareCreateToken(dto, extractBearer(request.headers?.authorization));
  }

  @Post('finalize-token')
  @UsePipes(new ZodValidationPipe(FinalizeCreateTokenSchema))
  @ApiOperation({
    summary: 'FINALIZE an END-USER-pays token creation (relay the signed funding blob)',
  })
  @ApiResponse({ status: 201, description: 'Token finalized on-chain; real identifiers returned' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async finalizeToken(
    @Body() dto: FinalizeCreateTokenDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'token creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before finalizing a rule-bound token.',
      );
    }
    return this.entities.finalizeCreateToken(dto, request.customer?.customerAddress, extractBearer(request.headers?.authorization));
  }

  @Post('prepare-agent')
  @UsePipes(new ZodValidationPipe(PrepareCreateAgentSchema))
  @ApiOperation({
    summary: 'PREPARE an END-USER-pays agent creation (returns unsigned funding tx)',
  })
  @ApiResponse({ status: 201, description: 'Prepared funding transaction for the wallet to sign' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async prepareAgent(
    @Body() dto: PrepareCreateAgentDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<PreparedAgentCreation> {
    // Cluster-ONLY, like prepare-account/prepare-token: there is no honest
    // in-memory equivalent of a real prepared funding tx — the in-memory store
    // can only mint a synthetic id, which is exactly the fake we are eliminating.
    // So fail honestly when off-cluster.
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'agent creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before creating a rule-bound agent.',
      );
    }
    return this.entities.prepareCreateAgent(dto, extractBearer(request.headers?.authorization));
  }

  @Post('finalize-agent')
  @UsePipes(new ZodValidationPipe(FinalizeCreateAgentSchema))
  @ApiOperation({
    summary: 'FINALIZE an END-USER-pays agent creation (relay the signed funding blob)',
  })
  @ApiResponse({ status: 201, description: 'Agent finalized on-chain; real identifiers returned' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async finalizeAgent(
    @Body() dto: FinalizeCreateAgentDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'agent creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before finalizing a rule-bound agent.',
      );
    }
    return this.entities.finalizeCreateAgent(dto, request.customer?.customerAddress, extractBearer(request.headers?.authorization));
  }

  @Post('prepare-topic')
  @UsePipes(new ZodValidationPipe(PrepareCreateTopicSchema))
  @ApiOperation({ summary: 'PREPARE an END-USER-pays Hedera topic creation (returns the unsigned create)' })
  @ApiResponse({ status: 201, description: 'Prepared topic create for the wallet to sign' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async prepareTopic(
    @Body() dto: PrepareCreateTopicDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<PreparedEntityCreation> {
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'topic creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before creating a rule-bound topic.',
      );
    }
    return this.entities.prepareCreateTopic(dto, extractBearer(request.headers?.authorization));
  }

  @Post('finalize-topic')
  @UsePipes(new ZodValidationPipe(FinalizeCreateEntitySchema))
  @ApiOperation({ summary: 'FINALIZE an END-USER-pays Hedera topic creation (relay the signed create)' })
  @ApiResponse({ status: 201, description: 'Topic finalized on-chain; real identifiers returned' })
  @ApiResponse({ status: 503, description: 'Smart-app not registered against a cluster' })
  async finalizeTopic(
    @Body() dto: FinalizeCreateEntityDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    if (!this.entities.isClusterMode()) {
      throw new ServiceUnavailableException(
        'topic creation requires a cluster-registered smart-app. Run `hsuite init` + ' +
          '`hsuite subscribe` (or set SUBSCRIPTION_APP_ID) so the smart-app authenticates ' +
          'against a cluster before finalizing a rule-bound topic.',
      );
    }
    return this.entities.finalizeCreateTopic(dto, request.customer?.customerAddress, extractBearer(request.headers?.authorization));
  }

  @Post('create-topic')
  @UsePipes(new ZodValidationPipe(CreateTopicEntitySchema))
  @ApiOperation({ summary: 'Create a topic entity bound to a published rule' })
  @ApiResponse({ status: 201, description: 'Topic entity created' })
  async createTopic(
    @Body() dto: CreateTopicEntityDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    const owner = request.customer?.customerAddress;
    const customerToken = extractBearer(request.headers?.authorization);
    if (this.entities.isClusterMode()) {
      try {
        return await this.entities.createTopic(dto, owner, customerToken);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    return this.store.createTopic(dto, owner);
  }

  @Post('create-agent')
  @UsePipes(new ZodValidationPipe(CreateAgentEntitySchema))
  @ApiOperation({ summary: 'Create an agent entity bound to a published rule' })
  @ApiResponse({ status: 201, description: 'Agent entity created' })
  async createAgent(
    @Body() dto: CreateAgentEntityDto,
    @Req() request: Request & { customer?: CustomerSessionInfo },
  ): Promise<EntityCreationResult> {
    const owner = request.customer?.customerAddress;
    const customerToken = extractBearer(request.headers?.authorization);
    if (this.entities.isClusterMode()) {
      try {
        return await this.entities.createAgent(dto, owner, customerToken);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    return this.store.createAgent(dto, owner);
  }

  @Get()
  @ApiOperation({ summary: 'List entities, optionally filtered by type' })
  @ApiResponse({ status: 200, description: 'Entities list' })
  async list(
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Query('type') type?: string,
  ): Promise<{ entities: EntityInfo[]; count: number }> {
    // The connected wallet (validated onto request.customer) scopes the list:
    // open/pre-login mode → undefined → the full list (today's fork-and-run
    // behavior); cluster + caller → app-owned/shared ∪ the caller's own.
    const caller = request.customer?.customerAddress;
    const customerToken = extractBearer(request.headers?.authorization);
    let parsedType: EntityType | undefined;
    if (type) {
      const result = EntityTypeSchema.safeParse(type);
      if (!result.success) {
        throw new BadRequestException(`invalid entity type: ${type}`);
      }
      parsedType = result.data;
    }
    if (this.entities.isClusterMode()) {
      try {
        const entities = await this.entities.listForOwner(caller, parsedType, customerToken);
        return { entities, count: entities.length };
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    const entities = this.store.listForOwner(caller, parsedType);
    return { entities, count: entities.length };
  }

  @Get(':entityId')
  @ApiOperation({ summary: 'Get an entity by id' })
  @ApiResponse({ status: 200, description: 'Entity found' })
  @ApiResponse({ status: 404, description: 'Entity not found' })
  async findOne(
    @Param('entityId') entityId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<EntityInfo> {
    // Cluster mode: read AS the caller — the host answers only the caller's own
    // entity; anyone else's id is a 404, exactly like an unknown one. The
    // cluster's answer is the only answer: a cluster failure is never served
    // from the in-memory store, one namespace shared by every caller.
    if (this.entities.isClusterMode()) {
      const found = await this.entities.findOne(entityId, extractBearer(authorization));
      if (found) return found;
      throw new NotFoundException(`entity ${entityId} not found`);
    }
    const found = this.store.findOne(entityId);
    if (!found) throw new NotFoundException(`entity ${entityId} not found`);
    return found;
  }

  @Delete(':entityId')
  @ApiOperation({ summary: 'Delete an entity (owner-scoped in cluster mode)' })
  @ApiResponse({ status: 200, description: 'Entity deleted' })
  @ApiResponse({ status: 403, description: 'Forbidden — not the recorded owner' })
  @ApiResponse({ status: 404, description: 'Entity not found' })
  async remove(
    @Param('entityId') entityId: string,
    @Req() request: Request & { customer?: CustomerSessionInfo },
    @Headers('authorization') authorization?: string,
    // `?force=true` bypasses the host's funded-account guard: the entity is
    // removed from the API/signing routes even though the on-chain account still
    // holds funds (the on-chain account itself survives). The host performs the
    // cross-cluster removal + tombstones so it does not resurrect.
    @Query('force') force?: string,
  ): Promise<{ deleted: boolean }> {
    const caller = request.customer?.customerAddress;
    const customerToken = extractBearer(authorization);

    if (this.entities.isClusterMode()) {
      const info = await this.entities.findOne(entityId, customerToken);
      if (!info) throw new NotFoundException(`entity ${entityId} not found`);
      if (caller && info.owner !== caller) {
        throw new ForbiddenException(`entity ${entityId} is not owned by the caller`);
      }
      const deleted = await this.entities.remove(entityId, caller, customerToken, force === 'true');
      return { deleted };
    }

    // In-memory/store fallback.
    const found = this.store.findOne(entityId);
    if (!found) throw new NotFoundException(`entity ${entityId} not found`);
    const deleted = this.store.remove(entityId);
    return { deleted };
  }
}
