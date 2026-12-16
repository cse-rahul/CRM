import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { resetConfigCache } from '../src/config';
import { RequestContext, type Principal } from '../src/core/context/request-context';
import { DatabaseService } from '../src/core/database/database.service';
import { createUser, provisionTenant, type ProvisionResult } from '../src/seed/provision';

export const PASSWORD = 'Str0ng-Passw0rd!';

export interface TestUser {
  id: string;
  email: string;
  token: string;
  refreshToken: string;
}

export interface TestWorld {
  app: INestApplication;
  db: DatabaseService;
  http: () => ReturnType<typeof request>;
  tenant: ProvisionResult & { slug: string };
  /** Create a user with a role path and profile name, and log them in. */
  user: (opts: { role: string; profile: string; name?: string }) => Promise<TestUser>;
  login: (email: string, password?: string, totp?: string) => request.Test;
  /** Run code as a user, outside HTTP (for service-level tests). */
  as: <T>(u: { id: string }, profile: string, role: string, fn: () => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
}

export async function createWorld(): Promise<TestWorld> {
  resetConfigCache();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.init();
  const db = app.get(DatabaseService);
  const slug = `t-${randomUUID().slice(0, 8)}`;
  const tenant = { ...(await provisionTenant(db, slug, `Tenant ${slug}`)), slug };
  const http = () => request(app.getHttpServer());

  const login = (email: string, password = PASSWORD, totp?: string) =>
    http().post('/api/v1/auth/login').send({ tenant: slug, email, password, ...(totp ? { totp } : {}) });

  const user: TestWorld['user'] = async ({ role, profile, name }) => {
    const email = `${randomUUID().slice(0, 8)}@example.com`;
    const u = await createUser(db, tenant.tenantId, {
      email, name: name ?? email, password: PASSWORD, roleId: tenant.roles[role]!, profileId: tenant.profiles[profile]!,
    });
    const res = await login(email);
    if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return { id: u.id, email, token: res.body.accessToken, refreshToken: res.body.refreshToken };
  };

  const as: TestWorld['as'] = (u, profile, role, fn) => {
    const principal: Principal = {
      tenantId: tenant.tenantId, userId: u.id, actorType: 'USER', profileId: tenant.profiles[profile]!,
      rolePath: role, systemPermissions: [],
    };
    return RequestContext.run({ requestId: randomUUID(), principal }, fn);
  };

  return { app, db, http, tenant, user, login, as, close: () => app.close() };
}

export const bearer = (u: { token: string }) => ({ Authorization: `Bearer ${u.token}` });
