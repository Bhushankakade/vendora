import { startTelemetry } from './observability/telemetry';
startTelemetry();

import { Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const configService = app.get(ConfigService);
  const logger = new Logger('Bootstrap');

  const prefix = configService.get<string>('API_PREFIX') ?? 'api/v1';
  const port = Number(configService.get<string>('PORT') ?? 3000);

  app.use(helmet());
  app.enableCors();
  app.setGlobalPrefix(prefix);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Vendora Marketplace API')
    .setDescription(
      'Multi-vendor e-commerce marketplace backend (India / INR) built with NestJS, Prisma 7, PostgreSQL, and BullMQ.',
    )
    .setVersion('1.0.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(port);
  logger.log(`Vendora API listening on http://localhost:${port}/${prefix}`);
  logger.log(`Swagger docs available at http://localhost:${port}/api/docs`);
}

void bootstrap();
