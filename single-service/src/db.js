'use strict';
const { Pool } = require('pg');

function createDatabase(config, PoolClass = Pool) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(config.schema))
    throw new Error('Invalid database schema');
  const tables = new Set([
    'users',
    'user_contacts',
    'groups',
    'group_members',
    'channels',
    'channel_subscriptions',
    'key_bundles',
    'attachments',
    'messages',
    'chat_deletions',
    'migrations',
  ]);
  // Explicit table placeholders keep schema isolation safe with transaction
  // poolers (Neon/PgBouncer), without connection-level search_path settings.
  const compile = (text) =>
    text.replace(/\{\{([a-z_]+)\}\}/g, (_match, name) => {
      if (!tables.has(name)) throw new Error('Unknown database table');
      return `"${config.schema}"."${name}"`;
    });
  const url = new URL(config.databaseUrl);
  const sslMode = url.searchParams.get('sslmode');
  // pg connection-string SSL options must not override certificate verification.
  for (const name of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert'])
    url.searchParams.delete(name);
  const pool = new PoolClass({
    connectionString: url.href,
    ssl:
      config.ssl || (sslMode && sslMode !== 'disable')
        ? { rejectUnauthorized: true }
        : false,
    max: config.poolMax,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
  });
  pool.on('error', () => console.error('Idle PostgreSQL connection failed'));
  return {
    query: (text, params) => pool.query(compile(text), params),
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work({
          query: (text, params) => client.query(compile(text), params),
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
module.exports = { createDatabase };
