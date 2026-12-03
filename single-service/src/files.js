'use strict';
const { randomBytes } = require('node:crypto');
const express = require('express');
const { ensure, id, UUID, FILE_ID, MAX_IMAGE_BYTES, HOUR } = require('./util');
const { inspect } = require('./images');

function createFiles(db, auth, communities) {
  async function metadata(fileId, client = db) {
    ensure(
      typeof fileId === 'string' && FILE_ID.test(fileId),
      404,
      'Image unavailable',
    );
    const row = (
      await client.query(
        'SELECT id,metadata,"expiresAt" FROM {{attachments}} WHERE id=$1 AND "expiresAt">now()',
        [fileId],
      )
    ).rows[0];
    return row
      ? { ...row.metadata, id: row.id, expiresAt: row.expiresAt }
      : null;
  }
  function mount(app) {
    app.use('/files', auth.middleware);
    app.post(
      '/files',
      express.raw({
        type: 'application/octet-stream',
        limit: MAX_IMAGE_BYTES + 16,
      }),
      async (req, res) => {
        const { recipientId, groupId, channelId, messageId, mediaType } =
          req.query;
        const targets = [recipientId, groupId, channelId].filter(
          (v) => v !== undefined,
        );
        ensure(
          targets.length === 1 &&
            typeof targets[0] === 'string' &&
            typeof messageId === 'string' &&
            UUID.test(messageId) &&
            ['image/jpeg', 'image/png', 'image/webp'].includes(mediaType) &&
            Object.keys(req.query).every((k) =>
              [
                'recipientId',
                'groupId',
                'channelId',
                'messageId',
                'mediaType',
              ].includes(k),
            ),
          400,
          'Use one image and one target',
        );
        id(targets[0]);
        const isPublic = channelId !== undefined;
        ensure(
          Buffer.isBuffer(req.body) &&
            req.body.length >= (isPublic ? 1 : 17) &&
            req.body.length <= MAX_IMAGE_BYTES + (isPublic ? 0 : 16),
          400,
          'Image must be at most 1 MB',
        );
        if (isPublic) {
          const image = await inspect(req.body);
          ensure(
            `image/${image.format === 'jpeg' ? 'jpeg' : image.format}` ===
              mediaType &&
              image.width <= 4096 &&
              image.height <= 4096,
            400,
            'Invalid public image',
          );
        }
        const fileId = randomBytes(12).toString('hex');
        const result = await db.transaction(async (client) => {
          let targetExpiry, scope;
          if (recipientId) {
            const recipient = await auth.account(recipientId, client);
            ensure(recipient, 404, 'Recipient unavailable');
            targetExpiry = recipient.expiresAt.getTime();
            scope = { recipientId };
          } else if (groupId) {
            const grant = auth.verifyGrant(
              req.headers['x-upload-grant'],
              req.user.id,
              'group-messages',
            );
            const group = await communities.group(
              req.user.id,
              groupId,
              client,
              true,
            );
            ensure(
              grant.groupId === group.id && grant.version === group.version,
              403,
              'Refresh group membership',
            );
            targetExpiry = group.expiresAt.getTime();
            scope = {
              groupId,
              version: group.version,
              recipientIds: group.members.map((m) => m.id),
            };
          } else {
            const grant = auth.verifyGrant(
              req.headers['x-upload-grant'],
              req.user.id,
              'channel-rooms',
            );
            const channel = await communities.channel(
              req.user.id,
              channelId,
              client,
              true,
            );
            ensure(
              channel.isOwner &&
                grant.publishers?.some((c) => c.id === channel.id),
              403,
              'Only the channel owner can upload',
            );
            targetExpiry = channel.expiresAt.getTime();
            scope = { channelId, public: true };
          }
          const expiresAt = new Date(
            Math.min(
              Date.now() + HOUR,
              req.user.expiresAt.getTime(),
              targetExpiry,
            ),
          );
          const record = {
            ownerId: String(req.user.id),
            ...scope,
            messageId,
            mediaType,
            bytes: req.body.length - (isPublic ? 0 : 16),
          };
          await client.query(
            `INSERT INTO {{attachments}} (id,"ownerId","recipientId","groupId","channelId","messageId",metadata,data,"expiresAt")
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              fileId,
              req.user.id,
              recipientId || null,
              groupId || null,
              channelId || null,
              messageId,
              record,
              req.body,
              expiresAt,
            ],
          );
          return {
            id: fileId,
            messageId,
            mediaType,
            bytes: record.bytes,
            expiresAt,
          };
        });
        res.status(201).json(result);
      },
    );
    async function accessible(req) {
      ensure(FILE_ID.test(req.params.id), 404, 'Image unavailable');
      const row = (
        await db.query(
          'SELECT * FROM {{attachments}} WHERE id=$1 AND "expiresAt">now()',
          [req.params.id],
        )
      ).rows[0];
      ensure(row, 404, 'Image unavailable or expired');
      const userId = String(req.user.id),
        meta = row.metadata;
      ensure(
        meta.public === true ||
          meta.ownerId === userId ||
          meta.recipientId === userId ||
          meta.recipientIds?.includes(userId),
        404,
        'Image unavailable',
      );
      return row;
    }
    app.get('/files/:id', async (req, res) => {
      const row = await accessible(req);
      res.type('application/octet-stream').send(row.data);
    });
    app.get('/files/:id/metadata', async (req, res) => {
      const row = await accessible(req);
      const { ownerId, recipientId, groupId, channelId, messageId } =
        row.metadata;
      res.json({
        id: row.id,
        ownerId,
        recipientId,
        groupId,
        channelId,
        messageId,
        public: row.metadata.public === true,
        expiresAt: row.expiresAt,
      });
    });
    app.delete('/files/:id', async (req, res) => {
      ensure(FILE_ID.test(req.params.id), 404, 'Image unavailable');
      await db.query(
        'DELETE FROM {{attachments}} WHERE id=$1 AND "ownerId"=$2',
        [req.params.id, req.user.id],
      );
      res.sendStatus(204);
    });
  }
  return { metadata, mount };
}
module.exports = { createFiles };
