import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { config } from './config';

/** Shared by main.ts and the API test suites, so tests run the same app the server does. */
export function configureApp(app: INestApplication): void {
  const express = app as NestExpressApplication;
  express.set('trust proxy', config().TRUST_PROXY);
  express.disable('x-powered-by');
  express.useBodyParser('json', { limit: '1mb' });
  // CSV imports send the file itself as the body (POST /imports). The service caps it at 10 MB.
  express.useBodyParser('text', { limit: '11mb', type: ['text/csv', 'text/plain', 'application/csv'] });
  // Excel imports send the .xlsx bytes the same way.
  express.useBodyParser('raw', { limit: '11mb', type: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream'] });
  app.setGlobalPrefix('api/v1');
  app.enableShutdownHooks();
}
