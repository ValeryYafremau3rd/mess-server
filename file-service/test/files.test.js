const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { ObjectId } = require('mongodb');
const { createApp, MAX_IMAGE_BYTES, MAX_CIPHERTEXT_BYTES } = require('../src/app');

test('encrypted file access, size limits, one-per-message and hard expiry', async () => {
  assert.equal(MAX_IMAGE_BYTES, 1024 * 1024);
  assert.equal(MAX_CIPHERTEXT_BYTES, 1024 * 1024 + 16);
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
            Object.entries(condition).every(
              ([key, value]) => row[key] === value,
            ),
          ),
      );
    },
    async deleteOne(query) {
      const index = rows.findIndex(
        (row) =>
          String(row._id) === String(query._id) &&
          row.ownerId === query.ownerId,
      );
      if (index !== -1) rows.splice(index, 1);
    },
  };
  const account = (id) => ({
    id: Number(id),
    expiresAt: new Date(
      Date.now() + (id === '4' ? -1000 : 86400000),
    ).toISOString(),
  });
  const app = createApp({
    files,
    secret: 'test-secret',
    issuer: 'test-issuer',
    lookupAccount: async (id) => account(id),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = (id) => ({
    Authorization: `Bearer ${jwt.sign({ sub: id, iss: 'test-issuer' }, 'test-secret')}`,
  });
  const messageId = randomUUID();
  const path = `/files?recipientId=2&messageId=${messageId}&mediaType=image%2Fpng`;
  const ciphertext = randomBytes(128);
  const upload = (route = path, bytes = ciphertext, id = '1') =>
    fetch(base + route, {
      method: 'POST',
      headers: { ...auth(id), 'Content-Type': 'application/octet-stream' },
      body: bytes,
    });
  try {
    assert.equal((await fetch(base + '/files/no-id')).status, 401);
    assert.equal((await upload(path, ciphertext, '4')).status, 401);
    const forged = jwt.sign({ sub: '1', iss: 'test-issuer' }, 'wrong-secret');
    assert.equal(
      (
        await fetch(base + '/files/no-id', {
          headers: { Authorization: 'Bearer ' + forged },
        })
      ).status,
      401,
    );
    const response = await upload();
    assert.equal(response.status, 201);
    const stored = await response.json();
    assert.ok(
      Math.abs(Date.parse(stored.expiresAt) - Date.now() - 3600000) < 2000,
    );
    assert.equal(stored.key, undefined);
    assert.deepEqual(Buffer.from(rows[0].ciphertext.value()), ciphertext);
    assert.equal((await upload()).status, 409);
    for (const id of ['1', '2']) {
      const received = await fetch(base + '/files/' + stored.id, {
        headers: auth(id),
      });
      assert.equal(received.status, 200);
      assert.equal(received.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Buffer.from(await received.arrayBuffer()), ciphertext);
    }
    assert.equal(
      (await fetch(base + '/files/' + stored.id, { headers: auth('3') }))
        .status,
      404,
    );
    const metadata = await fetch(base + '/files/' + stored.id + '/metadata', {
      headers: auth('1'),
    });
    assert.equal((await metadata.json()).messageId, messageId);
    assert.equal(
      (await upload(path.replace('image%2Fpng', 'image%2Fsvg%2Bxml'))).status,
      400,
    );
    assert.equal(
      (
        await upload(
          path.replace(messageId, randomUUID()),
          Buffer.alloc(MAX_CIPHERTEXT_BYTES + 1),
        )
      ).status,
      413,
    );
    rows[0].expiresAt = new Date(0);
    assert.equal(
      (await fetch(base + '/files/' + stored.id, { headers: auth('2') }))
        .status,
      404,
    );
    assert.equal(
      (
        await fetch(base + '/files/' + stored.id + '/metadata', {
          headers: auth('1'),
        })
      ).status,
      404,
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
