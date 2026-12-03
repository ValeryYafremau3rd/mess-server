'use strict';

// Signal uses binary strings (one character per byte), including NUL. PostgreSQL
// jsonb cannot store NUL, so encode only at the persistence boundary. This is
// storage encoding, not encryption; clients still receive the original ciphertext.
function encodePayload(payload) {
  return {
    ...payload,
    body: Buffer.from(payload.body, 'latin1').toString('base64'),
    storageEncoding: 'base64',
  };
}
function decodePayload(payload) {
  if (payload.storageEncoding !== 'base64') return payload;
  const { storageEncoding, ...rest } = payload;
  return { ...rest, body: Buffer.from(rest.body, 'base64').toString('latin1') };
}
function mapPayloads(document, transform) {
  return {
    ...document,
    ...(document.payload ? { payload: transform(document.payload) } : {}),
    ...(document.copies
      ? {
          copies: document.copies.map((copy) => ({
            ...copy,
            payload: transform(copy.payload),
          })),
        }
      : {}),
  };
}
module.exports = {
  encodeDocument: (document) => mapPayloads(document, encodePayload),
  decodeDocument: (document) => mapPayloads(document, decodePayload),
};
