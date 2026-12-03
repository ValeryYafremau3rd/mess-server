'use strict';
const express = require('express');
const jwt = require('jsonwebtoken');
const { Binary, ObjectId } = require('mongodb');
const { imageSize } = require('image-size');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CIPHERTEXT_BYTES = MAX_IMAGE_BYTES + 16;
const FILE_TTL_MS = 60 * 60 * 1000;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validateUpload(query, bytes) {
  const { recipientId, groupId, channelId, messageId, mediaType } = query;
  const targets = [recipientId, groupId, channelId].filter(
    (value) => value !== undefined,
  );
  if (
    targets.length !== 1 ||
    typeof targets[0] !== 'string' ||
    !/^\d+$/.test(targets[0]) ||
    typeof messageId !== 'string' ||
    !UUID.test(messageId) ||
    !IMAGE_TYPES.includes(mediaType) ||
    Object.keys(query).some(
      (key) =>
        ![
          'recipientId',
          'groupId',
          'channelId',
          'messageId',
          'mediaType',
        ].includes(key),
    )
  ) {
    throw new HttpError(
      400,
      'Use one JPEG, PNG or WebP image with one target and a message id',
    );
  }
  const isPublic = channelId !== undefined;
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < (isPublic ? 1 : 17) ||
    bytes.length > (isPublic ? MAX_IMAGE_BYTES : MAX_CIPHERTEXT_BYTES)
  ) {
    throw new HttpError(400, 'Invalid image size');
  }
}

function createApp({ files, secret, issuer, lookupAccount }) {
  async function resolveScope(account, query, ticket, bytes) {
    const { recipientId, groupId, channelId, mediaType } = query;
    const isPublic = channelId !== undefined;
    let targetExpiry;
    let scope;
    if (recipientId !== undefined) {
      const recipient = await lookupAccount(recipientId);
      targetExpiry = Date.parse(recipient?.expiresAt);
      if (
        String(recipient?.id) !== recipientId ||
        !Number.isFinite(targetExpiry) ||
        targetExpiry <= Date.now()
      )
        throw new HttpError(404, 'Recipient unavailable');
      scope = { recipientId };
    } else {
      let grant;
      try {
        const suffix = isPublic ? 'channel-rooms' : 'group-messages';
        grant = jwt.verify(ticket, secret, {
          algorithms: ['HS256'],
          issuer: issuer + '/' + suffix,
          audience: suffix,
        });
        if (grant.sub !== String(account.id)) throw new Error();
      } catch {
        throw new HttpError(403, 'Refresh upload permissions');
      }
      if (isPublic) {
        const channel = grant.publishers?.find(
          (entry) => entry.id === channelId,
        );
        if (!channel)
          throw new HttpError(403, 'Only the channel owner can upload');
        targetExpiry = Date.parse(channel.expiresAt);
        let dimensions;
        try {
          dimensions = imageSize(bytes);
        } catch {
          throw new HttpError(400, 'Invalid image');
        }
        const detected = {
          jpg: 'image/jpeg',
          png: 'image/png',
          webp: 'image/webp',
        }[dimensions.type];
        if (
          detected !== mediaType ||
          !dimensions.width ||
          !dimensions.height ||
          dimensions.width > 4096 ||
          dimensions.height > 4096
        )
          throw new HttpError(
            400,
            'Use a JPEG, PNG or WebP image up to 4096 pixels',
          );
        scope = { channelId, public: true };
      } else {
        if (
          grant.groupId !== groupId ||
          !Array.isArray(grant.members) ||
          !grant.members.some((member) => member.id === String(account.id))
        )
          throw new HttpError(403, 'Group members only');
        targetExpiry = Date.parse(grant.groupExpiresAt);
        scope = {
          groupId,
          version: grant.version,
          recipientIds: grant.members.map((member) => member.id),
        };
      }
    }
    if (!Number.isFinite(targetExpiry) || targetExpiry <= Date.now())
      throw new HttpError(403, 'Upload permission expired');
    return { scope, targetExpiry };
  }
  async function findAccessible(id, userId) {
    if (!/^[a-f\d]{24}$/i.test(id))
      throw new HttpError(404, 'Image unavailable');
    const record = await files.findOne({
      _id: new ObjectId(id),
      expiresAt: { $gt: new Date() },
      $or: [
        { ownerId: userId },
        { recipientId: userId },
        { recipientIds: userId },
        { public: true },
      ],
    });
    if (!record) throw new HttpError(404, 'Image unavailable or expired');
    return record;
  }
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers':
        'Authorization, Content-Type, X-Upload-Grant',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/files', async (req, _res, next) => {
    try {
      const token = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
      if (!token) throw new HttpError(401, 'Unauthorized');
      let claims;
      try {
        claims = jwt.verify(token, secret, { algorithms: ['HS256'], issuer });
      } catch {
        throw new HttpError(401, 'Unauthorized');
      }
      const account = await lookupAccount(String(claims.sub));
      if (!account) throw new HttpError(401, 'Account unavailable');
      const expiry = Date.parse(account.expiresAt);
      if (
        String(account.id) !== String(claims.sub) ||
        !Number.isFinite(expiry) ||
        expiry <= Date.now()
      ) {
        throw new HttpError(401, 'Account expired');
      }
      req.account = account;
      next();
    } catch (error) {
      next(error);
    }
  });

  // Encrypted images are checked by clients; public channel images are checked here too.
  app.post(
    '/files',
    express.raw({
      type: 'application/octet-stream',
      limit: MAX_CIPHERTEXT_BYTES,
    }),
    async (req, res) => {
      validateUpload(req.query, req.body);
      const { messageId, mediaType } = req.query;
      const isPublic = req.query.channelId !== undefined;
      const { scope, targetExpiry } = await resolveScope(
        req.account,
        req.query,
        req.headers['x-upload-grant'],
        req.body,
      );
      const createdAt = new Date();
      const expiresAt = new Date(
        Math.min(
          createdAt.getTime() + FILE_TTL_MS,
          Date.parse(req.account.expiresAt),
          targetExpiry,
        ),
      );
      const record = {
        ownerId: String(req.account.id),
        ...scope,
        messageId,
        mediaType,
        bytes: req.body.length - (isPublic ? 0 : 16),
        ...(isPublic
          ? { data: new Binary(req.body) }
          : { ciphertext: new Binary(req.body) }),
        createdAt,
        expiresAt,
      };
      let result;
      try {
        result = await files.insertOne(record);
      } catch (error) {
        if (error.code === 11000)
          throw new HttpError(409, 'Only one image is allowed per message');
        throw error;
      }
      res.status(201).json({
        id: String(result.insertedId),
        messageId,
        mediaType,
        bytes: record.bytes,
        expiresAt,
      });
    },
  );

  app.get('/files/:id', async (req, res) => {
    const record = await findAccessible(req.params.id, String(req.account.id));
    res
      .type('application/octet-stream')
      .send(Buffer.from((record.data || record.ciphertext).value()));
  });

  app.get('/files/:id/metadata', async (req, res) => {
    const record = await findAccessible(req.params.id, String(req.account.id));
    res.json({
      id: String(record._id),
      ownerId: record.ownerId,
      recipientId: record.recipientId,
      groupId: record.groupId,
      channelId: record.channelId,
      public: record.public === true,
      messageId: record.messageId,
      expiresAt: record.expiresAt,
    });
  });

  app.delete('/files/:id', async (req, res) => {
    if (!/^[a-f\d]{24}$/i.test(req.params.id))
      throw new HttpError(404, 'Image unavailable');
    await files.deleteOne({
      _id: new ObjectId(req.params.id),
      ownerId: String(req.account.id),
    });
    res.sendStatus(204);
  });
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status =
      error.status || (error.type === 'entity.too.large' ? 413 : 503);
    res.status(status).json({
      error:
        status === 413
          ? 'Image must be at most 5 MB'
          : status >= 500
            ? 'File service temporarily unavailable'
            : error.message,
    });
  });
  return app;
}

module.exports = {
  createApp,
  HttpError,
  MAX_IMAGE_BYTES,
  MAX_CIPHERTEXT_BYTES,
  FILE_TTL_MS,
};
