'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createAuth } = require('../src/auth');
const { loadConfig } = require('../src/config');
const { searchParameters } = require('../src/search');
const { cursorSequence } = require('../src/util');

const config = { secret: 'a'.repeat(64), issuer: 'test-issuer' };
test('JWT verification checks signature, algorithm, issuer, expiry, subject and live account', async () => {
  let active = true,
    queries = 0;
  const auth = createAuth(
    {
      query: async () => {
        queries++;
        return {
          rows: active
            ? [{ id: 1, expiresAt: new Date(Date.now() + 60000) }]
            : [],
        };
      },
    },
    config,
  );
  const sign = (claims = {}, options = {}, secret = config.secret) =>
    jwt.sign({ sub: 1, iss: config.issuer, ...claims }, secret, {
      expiresIn: 60,
      ...options,
    });
  assert.equal((await auth.verify(sign())).user.id, 1);
  for (const token of [
    sign({}, {}, 'forged'),
    sign({ iss: 'other' }),
    sign({}, { expiresIn: -1 }),
    sign({}, { algorithm: 'HS384' }),
    sign({ sub: null }),
    sign({ sub: { id: 1 } }),
    jwt.sign({ sub: 1, iss: config.issuer }, config.secret),
    'eyJhbGciOiJub25lIn0.eyJzdWIiOjF9.',
  ]) {
    const before = queries;
    await assert.rejects(auth.verify(token), (error) => error.status === 401);
    assert.equal(queries, before, 'invalid JWT must not query the database');
  }
  active = false;
  await assert.rejects(auth.verify(sign()), (error) => error.status === 401);
});

test('signed upload/group grants are bound to account, issuer and audience', () => {
  const auth = createAuth({}, config),
    user = { id: 1, expiresAt: new Date(Date.now() + 60000) };
  const token = auth.grant(
    user,
    'group-messages',
    { groupId: '4', version: 1 },
    Date.now() + 60000,
  );
  assert.equal(auth.verifyGrant(token, 1, 'group-messages').groupId, '4');
  assert.throws(() => auth.verifyGrant(token, 2, 'group-messages'));
  assert.throws(() => auth.verifyGrant(token, 1, 'channel-rooms'));
  assert.throws(() => auth.verifyGrant(token + 'x', 1, 'group-messages'));
});

test('configuration rejects weak secrets and unsafe schema names', () => {
  const env = {
    JWT_SECRET: 'x'.repeat(32),
    DATABASE_URL: 'postgresql://localhost/test',
  };
  assert.equal(loadConfig(env).schema, 'mess_single');
  assert.throws(() => loadConfig({ ...env, JWT_SECRET: 'SECRET_KEY' }));
  assert.throws(() =>
    loadConfig({ ...env, DB_SCHEMA: 'public;DROP TABLE users' }),
  );
});

test('search escapes literal wildcards and validates page bounds and cursors', () => {
  assert.deepEqual(searchParameters('100%_\\', 10, ['postgres', '20']), [
    '%100\\%\\_\\\\%',
    20,
    11,
  ]);
  for (const args of [
    ['a', 0],
    ['a', 51],
    ['a', 1, ['es', '2']],
    ['a', 1, ['postgres', '2147483648']],
  ])
    assert.throws(() => searchParameters(...args));
  assert.equal(cursorSequence('00000000000000000000000a'), '10');
  assert.throws(() => cursorSequence('ffffffffffffffffffffffff'));
});
