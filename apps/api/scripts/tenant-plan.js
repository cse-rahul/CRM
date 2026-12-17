// Platform operators only (not part of the CRM UI): set an organisation's plan, licences and dates.
//
//   pnpm --filter @crm/api tenant:plan -- --tenant acme                      show the current plan
//   pnpm --filter @crm/api tenant:plan -- --tenant acme --plan GROWTH --seats 25 --starts 2027-01-01 --ends 2027-12-31
//   pnpm --filter @crm/api tenant:plan -- --tenant acme --trial-ends 2027-01-31   extend a trial
//
// Connects with MIGRATION_DATABASE_URL (the owner role), since it works across organisations.
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
const { PrismaClient } = require('@prisma/client');

const PLANS = ['TRIAL', 'STARTER', 'GROWTH', 'ENTERPRISE'];
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) args[a.slice(2)] = process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[++i] : 'true';
}
const date = (v, name) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`--${name} must be YYYY-MM-DD`);
  return new Date(`${v}T23:59:59+05:30`);
};

async function main() {
  if (!args.tenant) throw new Error('Give --tenant <slug>');
  const db = new PrismaClient({ datasources: { db: { url: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL } } });
  try {
    const t = await db.tenant.findUnique({ where: { slug: args.tenant } });
    if (!t) throw new Error(`No organisation with slug "${args.tenant}"`);
    const data = {};
    if (args.plan) {
      if (!PLANS.includes(args.plan)) throw new Error(`--plan must be one of ${PLANS.join(', ')}`);
      data.plan = args.plan;
    }
    if (args.seats) {
      const n = Number(args.seats);
      if (!Number.isInteger(n) || n < 1) throw new Error('--seats must be a whole number of at least 1');
      const used = await db.user.count({ where: { tenantId: t.id, status: { in: ['ACTIVE', 'INVITED'] } } });
      if (n < used) throw new Error(`${used} users hold licences; deactivate some before going down to ${n}`);
      data.seats = n;
    }
    if (args.starts) data.subscriptionStartsAt = date(args.starts, 'starts');
    if (args.ends) data.subscriptionEndsAt = date(args.ends, 'ends');
    if (args['trial-ends']) data.trialEndsAt = date(args['trial-ends'], 'trial-ends');
    if (args.status) {
      if (!['ACTIVE', 'SUSPENDED'].includes(args.status)) throw new Error('--status must be ACTIVE or SUSPENDED');
      data.status = args.status;
    }
    const after = Object.keys(data).length ? await db.tenant.update({ where: { id: t.id }, data }) : t;
    const used = await db.user.count({ where: { tenantId: t.id, status: { in: ['ACTIVE', 'INVITED'] } } });
    console.log({
      organisation: after.name, slug: after.slug, plan: after.plan, status: after.status, licences: after.seats, inUse: used,
      trialEndsAt: after.trialEndsAt, subscriptionStartsAt: after.subscriptionStartsAt, subscriptionEndsAt: after.subscriptionEndsAt,
    });
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
