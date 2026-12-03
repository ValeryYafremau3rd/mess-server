'use strict';
const { isDeepStrictEqual } = require('node:util');
const { encodeDocument, decodeDocument } = require('./ciphertext-storage');
const {
  ensure,
  id,
  envelope,
  cursorSequence,
  payload,
  HOUR,
  UUID,
  FILE_ID,
} = require('./util');

function createMessages(db, auth, communities, files) {
  async function save(client, kind, scope, userId, body, document, expiresAt) {
    const row = (
      await client.query(
        `INSERT INTO {{messages}} (kind,scope,"messageId","senderId","recipientId","groupId","channelId",document,"expiresAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (kind,scope,"messageId") DO UPDATE SET document=messages.document RETURNING *`,
        [
          kind,
          String(scope),
          body.id,
          id(userId),
          kind === 'direct' ? id(body.to) : null,
          kind === 'group' ? id(body.groupId) : null,
          kind === 'channel' ? id(body.channelId) : null,
          encodeDocument(document),
          expiresAt,
        ],
      )
    ).rows[0];
    const result = envelope(row);
    ensure(
      result.expiresAt > new Date().toISOString(),
      409,
      'Message id expired',
    );
    ensure(
      isDeepStrictEqual(decodeDocument(row.document), document),
      409,
      'Message ID already used',
    );
    return result;
  }
  async function image(client, userId, body, scope, extra = {}) {
    if (body.attachmentId === undefined) return null;
    ensure(
      typeof body.attachmentId === 'string' && FILE_ID.test(body.attachmentId),
      400,
      'One image is required',
    );
    const file = await files.metadata(body.attachmentId, client);
    ensure(
      file &&
        file.ownerId === String(userId) &&
        file.messageId === body.id &&
        Object.entries(scope).every(([k, v]) => file[k] === v) &&
        Object.entries(extra).every(([k, v]) => file[k] === v),
      403,
      'Image unavailable or not owned by this message',
    );
    return file;
  }
  async function direct(user, body) {
    ensure(
      body &&
        typeof body.id === 'string' &&
        body.id.length > 0 &&
        body.id.length <= 100 &&
        Object.keys(body).every((k) =>
          ['id', 'to', 'from', 'type', 'payload', 'attachmentId'].includes(k),
        ),
      400,
      'Invalid message',
    );
    const encrypted = payload(body.payload);
    const type = body.type || 'TEXT';
    ensure(
      ['TEXT', 'IMAGE'].includes(type) &&
        (type === 'IMAGE') === (body.attachmentId !== undefined),
      400,
      'Invalid image message',
    );
    return db.transaction(async (client) => {
      const recipient = await auth.account(body.to, client);
      ensure(recipient, 404, 'Recipient unavailable');
      const file = await image(client, user.id, body, {
        recipientId: String(body.to),
      });
      const expiresAt = new Date(
        Math.min(
          Date.now() + HOUR,
          user.expiresAt.getTime(),
          recipient.expiresAt.getTime(),
          file?.expiresAt.getTime() || Infinity,
        ),
      );
      return save(
        client,
        'direct',
        user.id,
        user.id,
        body,
        {
          id: body.id,
          from: String(user.id),
          to: String(body.to),
          type,
          payload: encrypted,
          ...(file ? { attachmentId: file.id } : {}),
        },
        expiresAt,
      );
    });
  }
  async function pending(userId, after = null) {
    return (
      await db.query(
        `SELECT m.* FROM {{messages}} m JOIN {{users}} sender ON sender.id=m."senderId"
      WHERE m.kind='direct' AND m."recipientId"=$1 AND m."expiresAt">now() AND sender."expiresAt">now()
      AND ($2::bigint IS NULL OR m.sequence>$2) ORDER BY m.sequence LIMIT 500`,
        [id(userId), cursorSequence(after)],
      )
    ).rows.map(envelope);
  }
  async function acknowledge(userId, deliveryId) {
    const sequence = cursorSequence(deliveryId);
    ensure(sequence, 400, 'Invalid message id');
    await db.query(
      'DELETE FROM {{messages}} WHERE sequence=$1 AND kind=\'direct\' AND "recipientId"=$2',
      [sequence, id(userId)],
    );
    return { success: true };
  }
  async function group(user, body) {
    ensure(
      body &&
        typeof body.id === 'string' &&
        UUID.test(body.id) &&
        Array.isArray(body.copies) &&
        body.copies.length <= 19 &&
        Object.keys(body).every((k) =>
          [
            'id',
            'groupId',
            'version',
            'ticket',
            'copies',
            'attachmentId',
          ].includes(k),
        ),
      400,
      'Invalid group message',
    );
    const grant = auth.verifyGrant(body.ticket, user.id, 'group-messages');
    return db.transaction(async (client) => {
      const current = await communities.group(
        user.id,
        body.groupId,
        client,
        true,
      );
      ensure(
        grant.groupId === current.id &&
          grant.version === current.version &&
          body.version === current.version,
        403,
        'Refresh group membership',
      );
      const recipients = new Set(
        current.members
          .map((m) => m.id)
          .filter((member) => member !== String(user.id)),
      );
      ensure(
        body.copies.length === recipients.size,
        400,
        'Encrypt for every group member',
      );
      const copies = body.copies.map((copy) => {
        ensure(
          copy && recipients.delete(copy.to),
          400,
          'Invalid group recipient',
        );
        return { to: copy.to, payload: payload(copy.payload, 50000) };
      });
      const file = await image(
        client,
        user.id,
        body,
        { groupId: current.id },
        { version: current.version },
      );
      if (file)
        ensure(
          file.public !== true &&
            current.members.every((m) => file.recipientIds?.includes(m.id)),
          403,
          'Invalid group image recipients',
        );
      return save(
        client,
        'group',
        current.id,
        user.id,
        body,
        {
          id: body.id,
          groupId: current.id,
          from: String(user.id),
          version: current.version,
          copies,
          ...(file ? { attachmentId: file.id } : {}),
        },
        new Date(
          Math.min(
            Date.now() + HOUR,
            user.expiresAt.getTime(),
            current.expiresAt.getTime(),
            file?.expiresAt.getTime() || Infinity,
          ),
        ),
      );
    });
  }
  function groupEnvelope(message, to) {
    const { copies, ...rest } = message;
    return {
      ...rest,
      to,
      payload: copies.find((copy) => copy.to === to).payload,
      type: rest.attachmentId ? 'IMAGE' : 'TEXT',
    };
  }
  async function groupHistory(user, body) {
    ensure(body, 400, 'Invalid history request');
    const grant = auth.verifyGrant(body.ticket, user.id, 'group-messages');
    const current = await communities.group(user.id, body.groupId);
    ensure(
      grant.groupId === current.id && grant.version === current.version,
      403,
      'Refresh group membership',
    );
    const rows = (
      await db.query(
        `SELECT m.* FROM {{messages}} m JOIN {{users}} sender ON sender.id=m."senderId" WHERE m.kind='group'
      AND m.scope=$1 AND m."expiresAt">now() AND sender."expiresAt">now()
      AND m.document->'copies' @> $2::jsonb AND ($3::bigint IS NULL OR m.sequence>$3) ORDER BY m.sequence LIMIT 51`,
        [
          current.id,
          JSON.stringify([{ to: String(user.id) }]),
          cursorSequence(body.cursor),
        ],
      )
    ).rows.map(envelope);
    return {
      success: true,
      items: rows
        .slice(0, 50)
        .map((row) => groupEnvelope(row, String(user.id))),
      nextCursor: rows.length > 50 ? rows[49]._id : null,
    };
  }
  async function channel(user, body, grant) {
    ensure(
      body &&
        typeof body.id === 'string' &&
        UUID.test(body.id) &&
        Object.keys(body).every((k) =>
          ['id', 'channelId', 'message', 'attachmentId'].includes(k),
        ),
      400,
      'Invalid channel post',
    );
    const text = typeof body.message === 'string' ? body.message.trim() : '';
    ensure(
      (text || body.attachmentId) && text.length <= 4000,
      400,
      'Send up to 4000 characters or one image',
    );
    return db.transaction(async (client) => {
      const current = await communities.channel(
        user.id,
        body.channelId,
        client,
        true,
      );
      ensure(
        current.isOwner &&
          grant &&
          grant.exp * 1000 > Date.now() &&
          grant.publishers?.some((c) => c.id === current.id),
        403,
        'Only the active channel owner can broadcast',
      );
      const file = await image(
        client,
        user.id,
        body,
        { channelId: current.id },
        { public: true },
      );
      const publicImage = file
        ? {
            version: 1,
            public: true,
            id: file.id,
            messageId: file.messageId,
            mediaType: file.mediaType,
            bytes: file.bytes,
            expiresAt: file.expiresAt.toISOString(),
          }
        : null;
      return save(
        client,
        'channel',
        current.id,
        user.id,
        body,
        {
          id: body.id,
          channelId: current.id,
          from: String(user.id),
          to: current.id,
          message: text,
          sender: { id: String(user.id), name: user.name },
          ...(publicImage ? { image: publicImage } : {}),
        },
        new Date(
          Math.min(
            Date.now() + HOUR,
            current.expiresAt.getTime(),
            file?.expiresAt.getTime() || Infinity,
          ),
        ),
      );
    });
  }
  async function channelHistory(user, body) {
    ensure(body, 400, 'Invalid history request');
    const current = await communities.channel(user.id, body.channelId);
    const rows = (
      await db.query(
        `SELECT * FROM {{messages}} WHERE kind='channel' AND scope=$1 AND "expiresAt">now()
      AND ($2::bigint IS NULL OR sequence<$2) ORDER BY sequence DESC LIMIT 51`,
        [current.id, cursorSequence(body.cursor)],
      )
    ).rows.map(envelope);
    return {
      success: true,
      items: rows.slice(0, 50),
      nextCursor: rows.length > 50 ? rows[49]._id : null,
    };
  }
  return {
    direct,
    pending,
    acknowledge,
    group,
    groupEnvelope,
    groupHistory,
    channel,
    channelHistory,
  };
}
module.exports = { createMessages };
