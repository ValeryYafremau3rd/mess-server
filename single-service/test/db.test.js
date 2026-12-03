'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabase } = require('../src/db');

test('Neon pooler queries qualify tables without connection search_path and verify TLS', async () => {
  let options;
  const queries = [];
  class FakePool {
    constructor(value) {
      options = value;
    }
    on() {}
    query(sql, params) {
      queries.push([sql, params]);
      return Promise.resolve({ rows: [] });
    }
    async connect() {
      return { query: this.query.bind(this), release() {} };
    }
    end() {}
  }
  const db = createDatabase(
    {
      schema: 'isolated',
      databaseUrl: 'postgresql://localhost/test?sslmode=require',
      poolMax: 5,
    },
    FakePool,
  );
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
  assert.equal(options.options, undefined);
  assert.equal(
    new URL(options.connectionString).searchParams.has('sslmode'),
    false,
  );
  await db.query('SELECT * FROM {{users}} WHERE name=$1', [
    'a value with {{messages}}',
  ]);
  assert.deepEqual(queries[0], [
    'SELECT * FROM "isolated"."users" WHERE name=$1',
    ['a value with {{messages}}'],
  ]);
  assert.throws(() => db.query('SELECT * FROM {{unknown}}'));
  queries.length = 0;
  await assert.rejects(
    db.transaction(async (client) => {
      await client.query('DELETE FROM {{messages}} WHERE sequence=$1', [1]);
      throw Error('rollback fixture');
    }),
    /rollback fixture/,
  );
  assert.deepEqual(
    queries.map((row) => row[0]),
    [
      'BEGIN',
      'DELETE FROM "isolated"."messages" WHERE sequence=$1',
      'ROLLBACK',
    ],
  );
});
