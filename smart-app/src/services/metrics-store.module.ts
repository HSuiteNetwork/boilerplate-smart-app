import { Global, Module } from '@nestjs/common';
import { MetricsStoreService } from './metrics-store.service';

/**
 * Provides the single app-wide {@link MetricsStoreService} ring buffer.
 *
 * `@Global` so the ONE instance is resolvable both by the root `APP_INTERCEPTOR`
 * (`PerformanceInterceptor`, the writer) and by `HealthController` inside
 * `HealthModule` (the reader). A plain provider in `AppModule.providers` is NOT
 * visible to a child module's controller (NestJS module encapsulation), which is
 * what caused the boot-time `Nest can't resolve MetricsStoreService` error — and
 * re-providing it per-module would recreate the split-brain (two buffers).
 */
@Global()
@Module({
  providers: [MetricsStoreService],
  exports: [MetricsStoreService],
})
export class MetricsStoreModule {}
