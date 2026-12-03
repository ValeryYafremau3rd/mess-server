'use strict';
const { ensure, id } = require('./util');

function validKeys(keys) {
  ensure(
    Array.isArray(keys) &&
      keys.length >= 1 &&
      keys.length <= 100 &&
      new Set(keys.map((k) => k?.id)).size === keys.length,
    400,
    'Invalid prekeys',
  );
  for (const key of keys)
    ensure(
      key &&
        Number.isSafeInteger(key.id) &&
        key.id > 0 &&
        typeof key.key === 'string' &&
        key.key.length > 0 &&
        key.key.length <= 256,
      400,
      'Invalid prekey',
    );
}
function createKeys(db, auth) {
  async function register(userId, body) {
    ensure(
      body && (body.userId == null || String(body.userId) === String(userId)),
      403,
      'Cannot register another account',
    );
    const b = body.bundle;
    ensure(
      b &&
        Number.isSafeInteger(b.registrationId) &&
        b.registrationId >= 0 &&
        typeof b.identityKey === 'string' &&
        b.identityKey.length > 0 &&
        b.identityKey.length <= 256,
      400,
      'Invalid key bundle',
    );
    validKeys(b.oneTimePreKeys);
    validKeys([b.signedPreKey]);
    ensure(
      typeof b.signedPreKey.signature === 'string' &&
        b.signedPreKey.signature.length > 0 &&
        b.signedPreKey.signature.length <= 512,
      400,
      'Invalid signature',
    );
    const bundle = {
      registrationId: b.registrationId,
      identityKey: b.identityKey,
      signedPreKey: {
        id: b.signedPreKey.id,
        key: b.signedPreKey.key,
        signature: b.signedPreKey.signature,
      },
      oneTimePreKeys: b.oneTimePreKeys.map((k) => ({ id: k.id, key: k.key })),
      lastPreKeyId: Math.max(...b.oneTimePreKeys.map((k) => k.id)),
    };
    await db.transaction(async (client) => {
      await client.query(
        'INSERT INTO {{key_bundles}} VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id(userId), bundle],
      );
      const stored = (
        await client.query(
          'SELECT bundle FROM {{key_bundles}} WHERE "userId"=$1 FOR UPDATE',
          [userId],
        )
      ).rows[0].bundle;
      ensure(
        stored.identityKey === bundle.identityKey,
        409,
        'Identity key changed; explicit account key reset required',
      );
    });
    return { success: true };
  }
  async function count(userId) {
    const row = (
      await db.query('SELECT bundle FROM {{key_bundles}} WHERE "userId"=$1', [
        id(userId),
      ])
    ).rows[0];
    return row
      ? {
          count: row.bundle.oneTimePreKeys.length,
          lastKeyId: row.bundle.lastPreKeyId,
        }
      : null;
  }
  async function append(userId, body) {
    ensure(
      body && (body.userId == null || String(body.userId) === String(userId)),
      403,
      'Cannot upload another account’s keys',
    );
    validKeys(body.oneTimePreKeys);
    await db.transaction(async (client) => {
      const row = (
        await client.query(
          'SELECT bundle FROM {{key_bundles}} WHERE "userId"=$1 FOR UPDATE',
          [id(userId)],
        )
      ).rows[0];
      ensure(row, 404, 'Register keys first');
      const b = row.bundle,
        keys = body.oneTimePreKeys.map((k) => ({ id: k.id, key: k.key }));
      ensure(
        Math.min(...keys.map((k) => k.id)) > b.lastPreKeyId,
        409,
        'Prekey IDs must increase',
      );
      ensure(
        b.oneTimePreKeys.length + keys.length <= 1000,
        400,
        'Too many unused prekeys',
      );
      b.oneTimePreKeys.push(...keys);
      b.lastPreKeyId = Math.max(...keys.map((k) => k.id));
      await client.query(
        'UPDATE {{key_bundles}} SET bundle=$2 WHERE "userId"=$1',
        [userId, b],
      );
    });
    return { success: true, countAdded: body.oneTimePreKeys.length };
  }
  async function take(userId) {
    return db.transaction(async (client) => {
      ensure(await auth.account(userId, client), 404, 'Recipient unavailable');
      const row = (
        await client.query(
          'SELECT bundle FROM {{key_bundles}} WHERE "userId"=$1 FOR UPDATE',
          [id(userId)],
        )
      ).rows[0];
      if (!row)
        return { error: 'Recipient has not registered encryption keys' };
      const b = row.bundle,
        oneTimePreKey = b.oneTimePreKeys.pop() || null;
      await client.query(
        'UPDATE {{key_bundles}} SET bundle=$2 WHERE "userId"=$1',
        [userId, b],
      );
      return {
        registrationId: b.registrationId,
        identityKey: b.identityKey,
        signedPreKey: b.signedPreKey,
        oneTimePreKey,
      };
    });
  }
  return { register, count, append, take };
}
module.exports = { createKeys, validKeys };
