import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { BaasModule } from '../../services/baas.module';
import { RulesModule } from '../rules/rules.module';

@Module({
  imports: [BaasModule, RulesModule],
  controllers: [AccountsController],
  providers: [AccountsService],
})
export class AccountsModule {}
