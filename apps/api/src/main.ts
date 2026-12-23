import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { config } from './config';

/**
 * In a single-server deployment the API also serves the built web app (WEB_DIST, the Vite dist folder), so the app
 * and /api/v1 share one origin, as the Vite proxy gives them in development. Hashed assets are cached for a year;
 * index.html never, so a new release shows on the next load. Any other GET outside /api returns index.html, for the
 * app's own routes.
 */
function serveWeb(app: NestExpressApplication, dir: string): void {
  const index = join(dir, 'index.html');
  app.useStaticAssets(dir, {
    index: false,
    setHeaders: (res, path) => {
      res.setHeader('Cache-Control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/api') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(index);
  });
}

async function main(): Promise<void> {
  const cfg = config(); // fail fast on a bad environment
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  configureApp(app);
  const web = process.env.WEB_DIST ? resolve(process.env.WEB_DIST) : null;
  if (web && existsSync(join(web, 'index.html'))) {
    serveWeb(app, web);
    new Logger('Bootstrap').log(`Serving the web app from ${web}`);
  }
  await app.listen(cfg.PORT);
  new Logger('Bootstrap').log(`API listening on port ${cfg.PORT} (/api/v1)`);
}

void main();
