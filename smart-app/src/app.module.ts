import { Module, Logger, Provider } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { SdkRequestContextInterceptor } from '@hsuite/smart-engines-sdk/nestjs';
import { join } from 'path';
import { CustomerSessionGuard } from './auth/customer-session.guard';
import { GlobalExceptionFilter } from './filters/global-exception.filter';
import { LoggingInterceptor } from './interceptors/logging.interceptor';
import { HealthModule } from './modules/health/health.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { TokensModule } from './modules/tokens/tokens.module';
import { TransfersModule } from './modules/transfers/transfers.module';
import { RulesModule } from './modules/rules/rules.module';
import { EntitiesModule } from './modules/entities/entities.module';
import { BaasModule } from './services/baas.module';
import { RouteParamPipe } from './common/route-param.pipe';
import { PerformanceInterceptor } from './common/interceptors/performance.interceptor';
import { MetricsStoreModule } from './services/metrics-store.module';
import { SmartEngineServiceModule } from './services/smart-engine-service.module';

/**
 * Who a request acts for, registered globally:
 *
 *  - `CustomerSessionGuard` validates the customer's bearer (cluster mode) and
 *    stamps `request.customer` + `request.customerToken`;
 *  - the SDK's `SdkRequestContextInterceptor` then runs the handler inside a
 *    request context holding that token, so every BaaS call the handler makes
 *    on a customer-scoped plane (db, storage, messaging, functions, entities,
 *    records, receipts) is forwarded for the customer even where a service
 *    forgot to pass it, and a platform-paid write relayed for the customer
 *    (rule publish, single-shot entity create) is refused unless the app
 *    explicitly sponsors it. Routes marked
 *    `@AppOwnerOnly()` get no context: their calls are the app's own.
 *
 * Guards run before interceptors, so the token is always stamped first. In
 * open mode the guard stamps nothing and the interceptor passes the request
 * straight through. Exported so the wire tests mount exactly this
 * registration.
 */
export const CUSTOMER_REQUEST_ENHANCERS: Provider[] = [
  { provide: APP_GUARD, useClass: CustomerSessionGuard },
  { provide: APP_INTERCEPTOR, useClass: SdkRequestContextInterceptor },
  // A route param may not re-route the upstream call built from it.
  { provide: APP_PIPE, useClass: RouteParamPipe },
];

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: ['/api/(.*)'],
    }),
    ConfigModule.forRoot({
      isGlobal: true,
      // Resolve relative to this source file so the env file is found regardless
      // of the cwd from which the app is started (ts-node dev, dist/, tests).
      envFilePath: [
        // smart-app/ — `__dirname` is smart-app/src under ts-node, smart-app/dist built.
        join(__dirname, '..', '.env.local'),
        join(__dirname, '..', '.env'),
        '.env.local',
        '.env',
      ],
    }),
    // The SDK's SmartEngineService only — NOT `SmartEngineModule`, whose global
    // guards would lock out every route of this app (see the module's doc).
    SmartEngineServiceModule,
    // Module order is not load-bearing here now that the agents plane is gone
    // (route precedence within a namespace is enforced by controller-array order
    // inside each module, e.g. rules.module.ts). `@Global()` BaasService resolves
    // app-wide regardless of this order.
    MetricsStoreModule,
    RulesModule,
    BaasModule,
    HealthModule,
    AccountsModule,
    TokensModule,
    TransfersModule,
    EntitiesModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PerformanceInterceptor },
    ...CUSTOMER_REQUEST_ENHANCERS,
  ],
})
export class AppModule {
  private readonly logger = new Logger(AppModule.name);

  constructor() {
    this.logger.log('Smart App module initialized');
  }
}
