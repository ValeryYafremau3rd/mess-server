'use strict';
const { ensure, MAX_IMAGE_BYTES } = require('./util');
async function inspect(buffer) {
  ensure(
    Buffer.isBuffer(buffer) &&
      buffer.length > 0 &&
      buffer.length <= MAX_IMAGE_BYTES,
    400,
    'Choose an image up to 1 MB',
  );
  try {
    const metadata = await require('sharp')(buffer, {
      limitInputPixels: 20000000,
    }).metadata();
    ensure(
      ['jpeg', 'png', 'webp'].includes(metadata.format) &&
        (metadata.pages || 1) === 1,
      400,
      'Use JPEG, PNG or WebP',
    );
    return metadata;
  } catch {
    throw Object.assign(new Error('Choose a valid JPEG, PNG or WebP image'), {
      status: 400,
    });
  }
}
async function normalizeAvatar(buffer) {
  await inspect(buffer);
  try {
    const bytes = await require('sharp')(buffer, { limitInputPixels: 20000000 })
      .rotate()
      .resize(256, 256, { fit: 'cover' })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85 })
      .toBuffer();
    return 'data:image/jpeg;base64,' + bytes.toString('base64');
  } catch {
    throw Object.assign(new Error('Choose a valid JPEG, PNG or WebP image'), {
      status: 400,
    });
  }
}
async function profile(body = {}, file, current) {
  const name =
    body.name === undefined
      ? current?.name
      : typeof body.name === 'string'
        ? body.name.trim()
        : '';
  const description =
    body.description === undefined
      ? current?.description || ''
      : typeof body.description === 'string'
        ? body.description.trim()
        : null;
  ensure(
    name &&
      name.length >= 2 &&
      name.length <= 80 &&
      description !== null &&
      description.length <= 280,
    400,
    'Use a name of 2-80 characters and a description up to 280',
  );
  ensure(
    body.removeLogo === undefined ||
      [true, false, 'true', 'false'].includes(body.removeLogo),
    400,
    'Invalid logo option',
  );
  const remove = body.removeLogo === true || body.removeLogo === 'true';
  ensure(!(file && remove), 400, 'Choose a logo or remove it');
  return {
    name,
    description,
    logo: file
      ? await normalizeAvatar(file.buffer)
      : remove
        ? null
        : current?.logo || null,
  };
}
module.exports = { inspect, normalizeAvatar, profile };
