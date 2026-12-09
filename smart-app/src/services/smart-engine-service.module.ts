import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  SMART_ENGINE_CONFIG,
  SmartEngineService,
  type SmartEngineServiceConfig,
} from '@hsuite/smart-engines-sdk/nestjs';
import type { EnvConfig } from '../config/env-validation';

/**
 * Provides the SDK's {@link SmartEngineService} (the validator-direct profile
 * the accounts / tokens / transfers / health modules inject) — and nothing else.
 *
 * Why not `SmartEngineModule.forRootAsync(...)`: since SDK 7 that module also
 * registers the SDK's `CustomerSessionGuard` and `AppOwnerGuard` as global
 * guards. That guard has no open mode by design and reads its own `@Public()`
 * key, so importing the module answered 401 on every route of this app —
 * health included, in BOTH modes — before this app's dual-mode
 * `CustomerSessionGuard` (`src/auth/customer-session.guard.ts`) was consulted.
 * This app keeps its own guard (zero-cred open mode is the product) and gets
 * customer scoping from `BaasService.forCustomer`, which needs neither the
 * module's guards nor its `SDK_BAAS_CLIENT`.
 *
 * `@Global` so the one instance resolves in every feature module, exactly as the
 * module import did.
 */
@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: SMART_ENGINE_CONFIG,
      useFactory: (configService: ConfigService<EnvConfig>): SmartEngineServiceConfig => {
        // Default to the public testnet gateway so a fresh fork with NO env file
        // still boots (zero-cred open mode). The SDK client constructor throws on
        // an undefined URL, which would kill the advertised fork-and-run boot;
        // a URL alone flips nothing — cluster mode still requires SMART_HOST_URL
        // + XRPL creds (see BaasAuthService).
        const validatorBaseUrl =
          configService.get('VALIDATOR_URL') ?? 'https://gateway.testnet.hsuite.network';
        return {
          validatorBaseUrl,
          apiKey: configService.get('VALIDATOR_API_KEY'),
          timeout: configService.get('REQUEST_TIMEOUT', 30000),
          // Derive allowInsecure from the URL scheme, mirroring baas.service.ts.
          // In-cluster the engine entry is the smart-host over plain HTTP
          // (NetworkPolicy permits only smart-host:3100; no in-cluster TLS), so an
          // http:// baseUrl MUST be allowed — but we never read the prod-forbidden
          // ALLOW_INSECURE env to do it (env-validation throws if that's true in
          // production). External https:// URLs (local gateway) stay secure.
          allowInsecure: validatorBaseUrl.startsWith('http://'),
          // Don't fail module init on a transient connectivity blip — connect lazily
          // and let autoReconnect recover (the in-cluster host may still be warming).
          testConnection: false,
          autoReconnect: true,
          reconnectInterval: 5000,
        };
      },
      inject: [ConfigService],
    },
    SmartEngineService,
  ],
  exports: [SmartEngineService],
})
export class SmartEngineServiceModule {}
