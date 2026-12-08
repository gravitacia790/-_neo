// Run as the application user; credentials remain in the child environment, not command arguments.
require('dotenv').config({ quiet: true });
const { spawnSync } = require('node:child_process');

const destination = process.argv[2];
if (!destination || !process.env.DATABASE_URL) {
  console.error('Database backup requires a destination and DATABASE_URL.');
  process.exit(1);
}

const url = new URL(process.env.DATABASE_URL);
if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
  throw new Error('Only PostgreSQL backup is supported.');
}
const result = spawnSync('pg_dump', ['--format=custom', '--no-password', '--file', destination], {
  env: {
    ...process.env,
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGSSLMODE: url.searchParams.get('sslmode') || 'prefer',
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});
if (result.error) console.error('Could not start pg_dump.');
process.exit(result.status === 0 ? 0 : 1);
