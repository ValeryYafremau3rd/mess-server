'use strict';
const { decodeDocument } = require('./ciphertext-storage');
const MAX_IMAGE_BYTES = 1024 * 1024;
const HOUR = 3600000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
const FILE_ID = /^[a-f\d]{24}$/i;
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function ensure(condition, status, message) {
  if (!condition) throw new HttpError(status, message);
}
function id(value) {
  ensure(
    ['string', 'number'].includes(typeof value) &&
      /^[1-9]\d{0,9}$/.test(String(value)) &&
      Number(value) <= 2147483647,
    400,
    'Invalid id',
  );
  return Number(value);
}
function cursorSequence(value) {
  if (value == null || value === '') return null;
  ensure(
    typeof value === 'string' && FILE_ID.test(value),
    400,
    'Invalid history cursor',
  );
  const number = BigInt('0x' + value);
  ensure(number <= 9223372036854775807n, 400, 'Invalid history cursor');
  return number.toString();
}
function envelope(row) {
  return {
    ...decodeDocument(row.document),
    _id: BigInt(row.sequence).toString(16).padStart(24, '0'),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}
function payload(value, max = 1000000) {
  ensure(
    value &&
      [1, 3].includes(value.type) &&
      typeof value.body === 'string' &&
      value.body.length > 0 &&
      value.body.length <= max &&
      /^[\x00-\xff]+$/.test(value.body) &&
      Number.isSafeInteger(value.registrationId) &&
      value.registrationId >= 0 &&
      Object.keys(value).every((k) =>
        ['type', 'body', 'registrationId'].includes(k),
      ),
    400,
    'Invalid encrypted payload',
  );
  return {
    type: value.type,
    body: value.body,
    registrationId: value.registrationId,
  };
}
module.exports = {
  HttpError,
  ensure,
  id,
  cursorSequence,
  envelope,
  payload,
  MAX_IMAGE_BYTES,
  HOUR,
  UUID,
  FILE_ID,
};
