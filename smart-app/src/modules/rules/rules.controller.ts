import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
  UsePipes,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AppOwnerOnly } from '../../auth/app-owner-only';
import { ZodValidationPipe } from '../../validators/zod-validation.pipe';
import { RulesService } from './rules.service';
import { RulesStoreService } from './rules-store.service';
import {
  PublishRuleDto,
  PublishRuleSchema,
  PublishedRule,
  RuleType,
  RuleTypeSchema,
  SimulateRuleDto,
  SimulateRuleSchema,
  SimulationResult,
} from './rules.dto';

/** The 503 body for `POST /rules/simulate` without a cluster. */
export const SIMULATE_REQUIRES_CLUSTER =
  'simulate requires a cluster: only the Smart Engines canonical evaluator can judge a rule, and this ' +
  'smart-app is not connected to one. Run `hsuite init` (docs/ai/cli.md) to reach cluster mode — ' +
  'there is no local verdict.';

/**
 * Rules HTTP controller.
 *
 * Dual-implementation pattern: cluster mode proxies to `BaasClient.rules.*`,
 * otherwise publish / list / get fall back to the in-memory `RulesStoreService`.
 * `simulate` has no fallback (see its doc).
 */
@ApiTags('rules')
@Controller('rules')
export class RulesController {
  constructor(
    private readonly rules: RulesService,
    private readonly store: RulesStoreService,
  ) {}

  // App owner only. `rules.publish` is platform-paid (the
  // validator quorum signs, the platform pays the HCS write) and the rule is the
  // APP's (`rules.listByOwner` lists it under the app). Relayed for any customer
  // it would be the platform paying for every customer's publishes — and the
  // SDK refuses exactly that inside a customer request unless the app sponsors
  // it per call. This template does not sponsor customers: the owner publishes.
  @Post('publish')
  @AppOwnerOnly()
  @UsePipes(new ZodValidationPipe(PublishRuleSchema))
  @ApiOperation({ summary: 'Publish a rule to HCS (app owner only; in-memory in fallback mode)' })
  @ApiResponse({ status: 201, description: 'Rule published' })
  async publish(@Body() dto: PublishRuleDto): Promise<PublishedRule> {
    if (this.rules.isClusterMode()) {
      try {
        return await this.rules.publish(dto.rule);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    try {
      return this.store.publish(dto.rule);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
  }

  @Get()
  @ApiOperation({ summary: 'List published rules, optionally filtered by type' })
  @ApiResponse({ status: 200, description: 'Rules list' })
  async list(@Query('type') type?: string): Promise<{ rules: PublishedRule[]; count: number }> {
    let parsedType: RuleType | undefined;
    if (type) {
      const result = RuleTypeSchema.safeParse(type);
      if (!result.success) {
        throw new BadRequestException(`invalid rule type: ${type}`);
      }
      parsedType = result.data;
    }
    if (this.rules.isClusterMode()) {
      try {
        const rules = await this.rules.list(parsedType);
        return { rules, count: rules.length };
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    const rules = this.store.list(parsedType);
    return { rules, count: rules.length };
  }

  @Get(':consensusTimestamp')
  @ApiOperation({ summary: 'Get a published rule by consensus timestamp' })
  @ApiResponse({ status: 200, description: 'Rule found' })
  @ApiResponse({ status: 404, description: 'Rule not found' })
  async findOne(@Param('consensusTimestamp') consensusTimestamp: string): Promise<PublishedRule> {
    if (this.rules.isClusterMode()) {
      try {
        const found = await this.rules.findOne(consensusTimestamp);
        if (found) return found;
        throw new NotFoundException(`rule ${consensusTimestamp} not found`);
      } catch (error) {
        if (!(error instanceof ServiceUnavailableException)) throw error;
      }
    }
    const found = this.store.findOne(consensusTimestamp);
    if (!found) throw new NotFoundException(`rule ${consensusTimestamp} not found`);
    return found;
  }

  /**
   * Cluster-only, deliberately: only the platform's canonical evaluator may
   * judge a rule. This app has no copy of it, and the SDK ships no offline
   * one, so with no cluster there is no verdict — a 503, never a local
   * `isValid`. (The local stand-in this replaced answered `isValid: true` for
   * any rule that parsed: a bare agent rule "permitted" `token.wipe`, a rule
   * with a transfer cap "permitted" a transfer over it.)
   * A cluster that does not answer propagates the same way.
   */
  @Post('simulate')
  @UsePipes(new ZodValidationPipe(SimulateRuleSchema))
  @ApiOperation({ summary: 'Simulate evaluating a rule against an action+context (cluster mode only)' })
  @ApiResponse({ status: 200, description: 'Simulation result from the cluster\'s canonical evaluator' })
  @ApiResponse({ status: 503, description: 'No cluster: simulate requires a cluster' })
  async simulate(@Body() dto: SimulateRuleDto): Promise<SimulationResult> {
    if (!this.rules.isClusterMode()) {
      throw new ServiceUnavailableException(SIMULATE_REQUIRES_CLUSTER);
    }
    return this.rules.simulate({
      ruleRef: dto.ruleRef,
      rule: dto.rule,
      action: dto.action,
      context: dto.context,
    });
  }
}
