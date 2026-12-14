import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

it('keeps the privacy inventory aligned with migrated tables and columns', async () => {
  const require = createRequire(import.meta.url);
  const { pool } = require('../server/db');
  const { migrateUp } = require('../server/migrate');
  const inventory = readFileSync('docs/P1_INVENTORY.md', 'utf8');
  const fields = [...inventory.matchAll(/^\| (\w+) \| [^|]+ \| ([\w, ]+) \|$/gm)].flatMap(([, table, columns]) =>
    columns.split(', ').map((name) => table + '.' + name)
  );
  try {
    await migrateUp();
    const { rows } = await pool.query('SELECT table_name, column_name FROM information_schema.columns');
    expect(fields.sort()).toEqual(rows.map((r) => r.table_name + '.' + r.column_name).sort());
  } finally {
    await pool.end();
  }
});
