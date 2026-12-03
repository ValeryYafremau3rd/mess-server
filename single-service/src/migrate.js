'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createDatabase } = require('./db');
const { loadConfig } = require('./config');

async function migrate(db, schema) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(schema)) throw new Error('Invalid schema');
  await db.transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `mess-single:${schema}`,
    ]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await client.query(
      'CREATE TABLE IF NOT EXISTS {{migrations}} (name text PRIMARY KEY, checksum text NOT NULL)',
    );
    const directory = path.join(__dirname, '../migrations');
    for (const name of fs
      .readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .sort()) {
      const sql = fs
        .readFileSync(path.join(directory, name), 'utf8')
        .replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = (
        await client.query(
          'SELECT checksum FROM {{migrations}} WHERE name=$1',
          [name],
        )
      ).rows[0];
      if (existing && existing.checksum !== checksum)
        throw new Error(`Applied migration changed: ${name}`);
      if (!existing) {
        await client.query(sql);
        await client.query('INSERT INTO {{migrations}} VALUES ($1,$2)', [
          name,
          checksum,
        ]);
      }
    }
  });
}
if (require.main === module) {
  const config = loadConfig();
  const db = createDatabase(config);
  migrate(db, config.schema)
    .then(() => console.log('Database migrations applied'))
    .catch(() => {
      console.error(
        'Migration failed; check database access and migration history',
      );
      process.exitCode = 1;
    })
    .finally(() => db.close());
}
module.exports = { migrate };
