import { Module } from '@nestjs/common';
import { EntitiesController } from './entities.controller';
import { EntitiesService } from './entities.service';
import { EntitiesStoreService } from './entities-store.service';

/**
 * Entities module — wires the SDK-backed `EntitiesService` (cluster mode)
 * and the in-memory `EntitiesStoreService` (fallback) behind a single
 * `EntitiesController`.
 *
 * `BaasModule` is `@Global()` so `BaasService` resolves into
 * `EntitiesService`'s constructor without an explicit `imports` entry.
 */
@Module({
  controllers: [EntitiesController],
  providers: [EntitiesService, EntitiesStoreService],
  exports: [EntitiesService, EntitiesStoreService],
})
export class EntitiesModule {}
