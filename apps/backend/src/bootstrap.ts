import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { config } from './config.js';

export async function createApp() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: config.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'] });
  app.set('trust proxy', config.TRUST_PROXY);
  app.set('query parser', 'extended'); // attr[size]=50ml
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'same-site' } }));
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '1mb' });
  app.setGlobalPrefix('api/v1', { exclude: ['media/:folder/:file'] });
  app.enableShutdownHooks();
  return app;
}
