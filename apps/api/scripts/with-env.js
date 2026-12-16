// Runs a command with the repo-root .env loaded: node scripts/with-env.js prisma migrate deploy
const { spawnSync } = require('node:child_process');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
const [cmd, ...args] = process.argv.slice(2);
const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true });
process.exit(r.status ?? 1);
