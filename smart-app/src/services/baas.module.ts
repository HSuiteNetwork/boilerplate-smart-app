import { Module, Global } from '@nestjs/common';
import { BaasService } from './baas.service';
import { BaasAuthService } from './baas-auth.service';
import { BaasStoreService } from './baas-store.service';
import { BaasController } from './baas.controller';
import { FunctionsService } from './functions.service';
import { FunctionsStoreService } from './functions-store.service';
import { FunctionsController } from './functions.controller';

@Global()
@Module({
  controllers: [BaasController, FunctionsController],
  providers: [
    BaasAuthService,
    BaasService,
    BaasStoreService,
    FunctionsService,
    FunctionsStoreService,
  ],
  exports: [
    BaasService,
    BaasStoreService,
    FunctionsService,
    FunctionsStoreService,
  ],
})
export class BaasModule {}
