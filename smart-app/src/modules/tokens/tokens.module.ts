import { Module } from '@nestjs/common';
import { TokensController } from './tokens.controller';
import { TokensService } from './tokens.service';
import { BaasModule } from '../../services/baas.module';

@Module({
  imports: [BaasModule],
  controllers: [TokensController],
  providers: [TokensService],
})
export class TokensModule {}
