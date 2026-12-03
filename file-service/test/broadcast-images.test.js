const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { ObjectId } = require('mongodb');
const jwt = require('jsonwebtoken');
const { createApp } = require('../src/app');

test('group image snapshots stay private; channel uploads require ownership and validated image bytes', async () => {
  const rows = [];
  const files = {
    async insertOne(record) {
      if (
        rows.some(
          (row) =>
            row.ownerId === record.ownerId &&
            row.messageId === record.messageId,
        )
      )
        throw { code: 11000 };
      record._id = new ObjectId();
      rows.push(record);
      return { insertedId: record._id };
    },
    async findOne(query) {
      return rows.find(
        (row) =>
          String(row._id) === String(query._id) &&
          row.expiresAt > query.expiresAt.$gt &&
          query.$or.some((condition) =>
            Object.entries(condition).every(([key, value]) =>
              Array.isArray(row[key])
                ? row[key].includes(value)
                : row[key] === value,
            ),
          ),
      );
    },
  };
  const expiry = new Date(Date.now() + 86400000).toISOString();
  const app = createApp({
    files,
    secret: 'secret',
    issuer: 'issuer',
    lookupAccount: async (id) => ({ id, expiresAt: expiry }),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = (id) => ({
    Authorization: 'Bearer ' + jwt.sign({ sub: id, iss: 'issuer' }, 'secret'),
  });
  const grant = (suffix, claims) =>
    jwt.sign(
      { sub: '1', iss: 'issuer/' + suffix, aud: suffix, ...claims },
      'secret',
      { expiresIn: 300 },
    );
  const groupGrant = grant('group-messages', {
    groupId: '8',
    version: 2,
    members: [{ id: '1' }, { id: '2' }],
    groupExpiresAt: expiry,
  });
  const channelGrant = grant('channel-rooms', {
    publishers: [{ id: '9', expiresAt: expiry }],
  });
  const upload = (
    target,
    bytes,
    ticket,
    id = '1',
    messageId = randomUUID(),
    mediaType = 'image/png',
  ) =>
    fetch(
      base +
        '/files?' +
        new URLSearchParams({ ...target, messageId, mediaType }),
      {
        method: 'POST',
        headers: {
          ...auth(id),
          'Content-Type': 'application/octet-stream',
          ...(ticket ? { 'X-Upload-Grant': ticket } : {}),
        },
        body: bytes,
      },
    );
  const read = (file, id) =>
    fetch(base + '/files/' + file.id, { headers: auth(id) });
  try {
    const encrypted = randomBytes(128),
      messageId = randomUUID();
    assert.equal((await upload({ groupId: '8' }, encrypted)).status, 403);
    assert.equal(
      (await upload({ groupId: '8' }, encrypted, groupGrant, '3')).status,
      403,
    );
    const response = await upload(
      { groupId: '8' },
      encrypted,
      groupGrant,
      '1',
      messageId,
    );
    assert.equal(response.status, 201);
    const groupFile = await response.json();
    assert.equal(
      (await upload({ groupId: '8' }, encrypted, groupGrant, '1', messageId))
        .status,
      409,
    );
    assert.deepEqual(rows[0].recipientIds, ['1', '2']);
    assert.equal(rows[0].key, undefined);
    assert.equal((await read(groupFile, '2')).status, 200);
    assert.equal((await read(groupFile, '3')).status, 404);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1sAAAAASUVORK5CYII=',
      'base64',
    );
    assert.equal(
      (await upload({ channelId: '9' }, png, channelGrant, '2')).status,
      403,
    );
    assert.equal(
      (await upload({ channelId: '9' }, Buffer.from('<svg/>'), channelGrant))
        .status,
      400,
    );
    assert.equal(
      (
        await upload(
          { channelId: '9' },
          png,
          channelGrant,
          '1',
          randomUUID(),
          'image/webp',
        )
      ).status,
      400,
    );
    const oversized = Buffer.from(png);
    oversized.writeUInt32BE(5000, 16);
    assert.equal(
      (await upload({ channelId: '9' }, oversized, channelGrant)).status,
      400,
    );
    const publicResponse = await upload({ channelId: '9' }, png, channelGrant);
    assert.equal(publicResponse.status, 201);
    const publicFile = await publicResponse.json();
    assert.equal(rows[1].public, true);
    assert.equal(rows[1].bytes, png.length);
    assert.deepEqual(
      Buffer.from(await (await read(publicFile, '3')).arrayBuffer()),
      png,
    );
    rows[1].expiresAt = new Date(0);
    assert.equal((await read(publicFile, '3')).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
