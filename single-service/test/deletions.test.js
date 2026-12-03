'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDeletions } = require('../src/deletions');

function fixture(options = {}) {
  const queries = [];
  const cutoff = new Date();
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes('clock_timestamp')) return { rows: [{ cutoff }] };
      if (sql.startsWith('DELETE FROM {{messages}}'))
        return { rows: options.removed || [] };
      if (options.failNotifications && sql.includes('INSERT INTO'))
        throw Error('storage failed');
      return { rows: [] };
    },
  };
  const db = { query: client.query, transaction: async (work) => work(client) };
  const auth = {
    account: async () => ({}),
    verifyGrant: () => ({ groupId: '7', version: 2 }),
  };
  const communities = {
    group: async () => {
      if (options.nonMember) throw Error('Group members only');
      return {
        id: '7',
        version: options.stale ? 3 : 2,
        members: [{ id: '1' }, { id: '2' }],
      };
    },
    channel: async () => ({ id: '8', isOwner: options.owner !== false }),
  };
  return { service: createDeletions(db, auth, communities), queries, cutoff };
}

test('direct deletion scopes SQL to both participants and routes each chat key correctly', async () => {
  const { service, queries, cutoff } = fixture();
  const result = await service.remove(
    { id: 1 },
    { chatId: '2', messageId: 'message-id' },
  );
  const query = queries.find(({ sql }) =>
    sql.startsWith('DELETE FROM {{messages}}'),
  );
  assert.match(query.sql, /"senderId"=\$2 AND "recipientId"=\$3/);
  assert.match(query.sql, /"senderId"=\$3 AND "recipientId"=\$2/);
  assert.deepEqual(query.params, ['direct', 1, 2, cutoff, 'message-id']);
  assert.deepEqual(
    result.notifications.map(({ room, deletion }) => [room, deletion.chatId]),
    [
      ['user:1', '2'],
      ['user:2', '1'],
    ],
  );
  assert.equal(result.deletion.cutoff, cutoff.getTime());
  assert.ok(
    queries.some(({ sql }) => sql.startsWith('DELETE FROM {{attachments}}')),
  );
  const persisted = queries.find(({ sql }) =>
    sql.includes('INSERT INTO {{chat_deletions}}'),
  );
  assert.deepEqual(JSON.parse(persisted.params[0]), result.notifications);
  assert.equal(persisted.params[1].getTime(), cutoff.getTime() + 3600000);
});

test('group clearing includes current members and recipients of removed historical copies', async () => {
  const { service, queries } = fixture({
    removed: [{ document: { from: '3', copies: [{ to: '4' }] } }],
  });
  const result = await service.remove(
    { id: 1 },
    { chatId: 'group:7', ticket: 'signed' },
  );
  assert.deepEqual(result.notifications.map(({ room }) => room).sort(), [
    'user:1',
    'user:2',
    'user:3',
    'user:4',
  ]);
  const query = queries.find(({ sql }) =>
    sql.startsWith('DELETE FROM {{messages}}'),
  );
  assert.match(query.sql, /"groupId"=\$3/);
  assert.equal(query.params[4], null);
});

test('nonmembers, stale group grants and nonowner or expired channel grants cannot delete', async () => {
  for (const options of [{ nonMember: true }, { stale: true }]) {
    const { service, queries } = fixture(options);
    await assert.rejects(() =>
      service.remove({ id: 1 }, { chatId: 'group:7', ticket: 'signed' }),
    );
    assert.equal(queries.length, 0);
  }
  for (const [options, grant] of [
    [
      { owner: false },
      { exp: Date.now() / 1000 + 60, publishers: [{ id: '8' }] },
    ],
    [{}, { exp: 1, publishers: [{ id: '8' }] }],
    [{}, { exp: Date.now() / 1000 + 60, publishers: [] }],
  ]) {
    const { service, queries } = fixture(options);
    await assert.rejects(
      () => service.remove({ id: 1 }, { chatId: 'channel:8' }, grant),
      /owner/,
    );
    assert.equal(queries.length, 0);
  }
});

test('channel owner deletion targets the channel room', async () => {
  const { service } = fixture();
  const result = await service.remove(
    { id: 1 },
    { chatId: 'channel:8' },
    { exp: Date.now() / 1000 + 60, publishers: [{ id: '8' }] },
  );
  assert.equal(result.notifications[0].room, 'channel:8');
});

test('malformed requests never reach the database', async () => {
  for (const body of [
    null,
    {},
    { chatId: '01' },
    { chatId: 'group:bad' },
    { chatId: '2', messageId: {} },
    { chatId: '2', cutoff: 1 },
  ]) {
    const { service, queries } = fixture();
    await assert.rejects(() => service.remove({ id: 1 }, body));
    assert.equal(queries.length, 0);
  }
});

test('notification persistence failure rejects the transaction before fan-out', async () => {
  const { service } = fixture({ failNotifications: true });
  await assert.rejects(
    () => service.remove({ id: 1 }, { chatId: '2' }),
    /storage failed/,
  );
});

test('reconnect replay pages events only for the requested room', async () => {
  const calls = [],
    emitted = [];
  const db = {
    async query(sql, params) {
      calls.push({ sql, params });
      return {
        rows:
          calls.length === 1
            ? Array.from({ length: 500 }, (_, index) => ({
                sequence: String(index + 1),
                document: { chatId: '2', cutoff: index },
              }))
            : [],
      };
    },
  };
  await createDeletions(db).replay(
    { connected: true, emit: (...args) => emitted.push(args) },
    'user:1',
  );
  assert.equal(emitted.length, 500);
  assert.equal(emitted[0][0], 'CHAT_DELETED');
  assert.deepEqual(calls[1].params, ['user:1', '500']);
  assert.match(calls[0].sql, /"expiresAt">now\(\)/);
});
