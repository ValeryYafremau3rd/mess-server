'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { encodeDocument, decodeDocument } = require('../src/ciphertext-storage');
const { payload, envelope } = require('../src/util');

test('all 256 binary byte values round-trip through direct and group storage', () => {
  const body = Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString(
    'latin1',
  );
  const encrypted = payload({ type: 3, body, registrationId: 1 });
  for (const document of [
    { id: 'direct', payload: encrypted },
    { id: 'group', copies: [{ to: '2', payload: encrypted }] },
  ]) {
    const stored = encodeDocument(document);
    assert.ok(!JSON.stringify(stored).includes('\\u0000'));
    const restored = decodeDocument(JSON.parse(JSON.stringify(stored)));
    assert.deepEqual(restored, document);
    const delivered = envelope({
      document: stored,
      sequence: '1',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 1000),
    });
    if (delivered.payload) assert.equal(delivered.payload.body, body);
    else assert.equal(delivered.copies[0].payload.body, body);
  }
});

test('legacy messages without an encoding marker remain readable', () => {
  const document = {
    payload: { type: 1, body: 'existing-ciphertext', registrationId: 1 },
  };
  assert.deepEqual(decodeDocument(document), document);
  assert.throws(() =>
    payload({ type: 1, body: 'not binary: \u2603', registrationId: 1 }),
  );
});
