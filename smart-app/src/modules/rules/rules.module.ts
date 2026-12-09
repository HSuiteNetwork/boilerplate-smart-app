import { Module } from '@nestjs/common';
import { RulesController } from './rules.controller';
import { RulesService } from './rules.service';
import { RulesStoreService } from './rules-store.service';
import { AccountTemplatesController } from './account-templates.controller';
import { AccountTemplatesService } from './account-templates.service';

/**
 * Rules module — wires the SDK-backed `RulesService` (cluster mode) and the
 * in-memory `RulesStoreService` (fallback) behind a single `RulesController`.
 *
 * `BaasModule` is `@Global()` so `BaasService` resolves into `RulesService`'s
 * constructor without an explicit `imports` entry here.
 *
 * Controller order is load-bearing: `AccountTemplatesController` serves the
 * literal `GET /rules/templates` and MUST register before `RulesController`'s
 * parameterised `GET /rules/:consensusTimestamp` catch-all (Express precedence).
 */
@Module({
  controllers: [AccountTemplatesController, RulesController],
  providers: [RulesService, RulesStoreService, AccountTemplatesService],
  exports: [RulesService, RulesStoreService, AccountTemplatesService],
})
export class RulesModule {}
