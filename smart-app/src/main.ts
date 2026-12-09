import 'reflect-metadata';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { validateEnvironment } from './config/env-validation';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  // 1. Validate environment before starting
  logger.log('Validating environment configuration...');
  const env = validateEnvironment();

  // 2. Create NestJS application
  const app = await NestFactory.create(AppModule, {
    logger: env.DEBUG ? ['log', 'error', 'warn', 'debug', 'verbose'] : ['log', 'error', 'warn'],
    abortOnError: false,
  });

  // 3. Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    })
  );

  // 4. Enable CORS
  app.enableCors({
    origin: env.CORS_ORIGINS.split(',').map((o) => o.trim()),
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-Account-Id', 'X-Ledger-Id'],
  });

  // 5. Setup Swagger
  const swaggerConfig = new DocumentBuilder()
    .setTitle(env.APP_NAME)
    .setDescription(`${env.APP_DESCRIPTION}, Built on Smart Engines`)
    .setVersion('1.0.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Customer-session bearer from the SDK CustomerSessionClient.login (challenge → sign → verify on the host)' }, 'jwt')
    .addTag('health', 'Health checks')
    .addTag('accounts', 'Account operations')
    .addTag('tokens', 'Token lifecycle')
    .addTag('transfers', 'Transfer operations')
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  // 6. Swagger docs redirect (only if no frontend in public/)
  // Frontend is served by ServeStaticModule from public/
  // Swagger available at /api/docs

  // 7. Start listening
  const port = env.PORT;
  await app.listen(port);
  logger.log(`Smart App running on http://localhost:${port}`);
  logger.log(`Swagger docs at http://localhost:${port}/api/docs`);
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error('Failed to start Smart App:', error.message);
  process.exit(1);
});
