// Test environment: the crm_test database, connected as the app role so row-level security applies.
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

const host = process.env.TEST_DB_HOST ?? 'localhost:5432';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `postgresql://crm_app:crm_app@${host}/crm_test?schema=public&connection_limit=20`;
process.env.MIGRATION_DATABASE_URL = `postgresql://crm:crm@${host}/crm_test?schema=public`;
process.env.JWT_ACCESS_SECRET = 'test-access-secret-at-least-16';
process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
