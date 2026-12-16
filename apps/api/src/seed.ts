/**
 * First-run seed: tenant 'default', starter roles and profiles, the admin user and (optionally) the first
 * issuing entity, all from environment variables. Safe to run again: existing rows are left alone.
 *
 *   SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD           required
 *   SEED_TENANT_SLUG (default), SEED_TENANT_NAME   optional
 *   SEED_ENTITY_GSTIN, SEED_ENTITY_LEGAL_NAME, SEED_ENTITY_CODE, SEED_ENTITY_ADDRESS, SEED_ENTITY_CITY, SEED_ENTITY_PINCODE
 */
import 'reflect-metadata';
import { validateGstin } from '@crm/gst';
import { assertPasswordStrength } from './core/auth/auth.service';
import { DatabaseService } from './core/database/database.service';
import { createUser, provisionTenant } from './seed/provision';

async function main(): Promise<void> {
  const env = process.env;
  const email = env.SEED_ADMIN_EMAIL?.trim();
  const password = env.SEED_ADMIN_PASSWORD;
  if (!email || !password) throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in .env');
  await assertPasswordStrength(password, 10);

  const db = new DatabaseService();
  await db.onModuleInit();
  try {
    const slug = env.SEED_TENANT_SLUG || 'default';
    const t = await provisionTenant(db, slug, env.SEED_TENANT_NAME || 'My Company');
    console.log(`Tenant "${slug}" ready (${t.tenantId})`);

    const existing = await db.tx((tx) => tx.user.findUnique({ where: { tenantId_email: { tenantId: t.tenantId, email: email.toLowerCase() } } }), { tenantId: t.tenantId });
    const admin =
      existing ??
      (await createUser(db, t.tenantId, { email, name: 'Administrator', password, roleId: t.roles.ceo!, profileId: t.profiles.Administrator! }));
    console.log(existing ? `Admin ${email} already exists` : `Admin ${email} created`);

    const gstin = env.SEED_ENTITY_GSTIN?.trim();
    if (gstin) {
      const g = validateGstin(gstin);
      if (!g.valid) throw new Error(`SEED_ENTITY_GSTIN is not valid (${g.error})`);
      const code = env.SEED_ENTITY_CODE || 'MH';
      await db.tx(async (tx) => {
        const entity = await tx.issuingEntity.upsert({
          where: { tenantId_gstin: { tenantId: t.tenantId, gstin: g.gstin } },
          update: {},
          create: {
            tenantId: t.tenantId, code, gstin: g.gstin, stateCode: g.stateCode, pan: g.pan,
            legalName: env.SEED_ENTITY_LEGAL_NAME || 'My Company Private Limited',
            addressLine1: env.SEED_ENTITY_ADDRESS || 'Address line 1',
            city: env.SEED_ENTITY_CITY || 'City',
            pincode: env.SEED_ENTITY_PINCODE || '400001',
          },
        });
        await tx.userIssuingEntity.upsert({
          where: { userId_entityId: { userId: admin.id, entityId: entity.id } },
          update: {},
          create: { userId: admin.id, entityId: entity.id, tenantId: t.tenantId },
        });
        console.log(`Issuing entity ${code} (${g.gstin}) ready and granted to the admin`);
      }, { tenantId: t.tenantId });
    } else {
      console.log('No SEED_ENTITY_GSTIN: add issuing entities later in Settings');
    }
  } finally {
    await db.onModuleDestroy();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
