import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';

/**
 * HealthController reads request analytics from the root-singleton
 * MetricsStoreService (registered in AppModule) — it must NOT re-provide the
 * store or the PerformanceInterceptor here, or it gets a second, never-written
 * ring buffer (the former split-brain bug).
 */
@Module({
  controllers: [HealthController],
})
export class HealthModule {}
