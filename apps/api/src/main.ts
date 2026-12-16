import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { config } from './config';

async function main(): Promise<void> {
  const cfg = config(); // fail fast on a bad environment
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  configureApp(app);
  await app.listen(cfg.PORT);
  new Logger('Bootstrap').log(`API listening on http://localhost:${cfg.PORT}/api/v1`);
}

void main();
