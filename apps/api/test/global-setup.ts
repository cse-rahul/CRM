import { execSync } from 'node:child_process';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

/** Rebuild crm_test from the migrations before every run, as the owner role. */
export default async function globalSetup(): Promise<void> {
  require('./env');
  const ownerUrl = process.env.MIGRATION_DATABASE_URL!;
  const owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
  try {
    await owner.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
    await owner.$executeRawUnsafe('CREATE SCHEMA public');
  } finally {
    await owner.$disconnect();
  }
  execSync('npx prisma migrate deploy', {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, DATABASE_URL: ownerUrl },
    stdio: 'pipe',
  });
}
