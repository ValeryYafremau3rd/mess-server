'use strict';
const { ensure, id, HOUR } = require('./util');

function createDeletions(db, auth, communities) {
  async function remove(user, body, channelGrant) {
    ensure(
      body &&
        typeof body.chatId === 'string' &&
        (body.messageId === undefined ||
          (typeof body.messageId === 'string' &&
            body.messageId.length > 0 &&
            body.messageId.length <= 100)) &&
        Object.keys(body).every((key) =>
          ['chatId', 'messageId', 'ticket'].includes(key),
        ),
      400,
      'Invalid deletion request',
    );
    const kind = body.chatId.startsWith('group:')
      ? 'group'
      : body.chatId.startsWith('channel:')
        ? 'channel'
        : 'direct';
    const target = id(
      kind === 'direct' ? body.chatId : body.chatId.slice(kind.length + 1),
    );
    ensure(
      body.chatId === (kind === 'direct' ? '' : kind + ':') + target,
      400,
      'Invalid chat id',
    );
    return db.transaction(async (client) => {
      let members = [];
      if (kind === 'group') {
        const grant = auth.verifyGrant(body.ticket, user.id, 'group-messages');
        const current = await communities.group(user.id, target, client, true);
        ensure(
          grant.groupId === current.id && grant.version === current.version,
          403,
          'Refresh group membership',
        );
        members = current.members.map((member) => member.id);
      } else if (kind === 'channel') {
        const current = await communities.channel(
          user.id,
          target,
          client,
          true,
        );
        ensure(
          current.isOwner &&
            channelGrant &&
            channelGrant.exp * 1000 > Date.now() &&
            channelGrant.publishers?.some((entry) => entry.id === current.id),
          403,
          'Only the active channel owner can delete for recipients',
        );
      } else {
        ensure(
          await auth.account(target, client),
          404,
          'Recipient unavailable',
        );
      }
      // Use database time after authorization so both SQL and clients share one cutoff.
      // Include its entire millisecond: JavaScript dates truncate PostgreSQL microseconds.
      const cutoff = (await client.query('SELECT clock_timestamp() AS cutoff'))
        .rows[0].cutoff;
      const deletion = {
        chatId: body.chatId,
        cutoff: cutoff.getTime(),
        ...(body.messageId === undefined ? {} : { messageId: body.messageId }),
      };
      const params = [kind, user.id, target, cutoff, body.messageId ?? null];
      const scope =
        kind === 'direct'
          ? '(("senderId"=$2 AND "recipientId"=$3) OR ("senderId"=$3 AND "recipientId"=$2))'
          : kind === 'group'
            ? '"groupId"=$3 AND $2::integer IS NOT NULL'
            : '"channelId"=$3 AND $2::integer IS NOT NULL';
      const removed = (
        await client.query(
          `DELETE FROM {{messages}} WHERE kind=$1 AND ${scope}
          AND "createdAt"<($4::timestamptz + interval '1 millisecond')
          AND ($5::text IS NULL OR "messageId"=$5) RETURNING document`,
          params,
        )
      ).rows;
      // Images can survive a delivery ACK, so remove matching attachment rows too.
      const attachmentScope =
        kind === 'direct'
          ? '(("ownerId"=$1 AND "recipientId"=$2) OR ("ownerId"=$2 AND "recipientId"=$1))'
          : (kind === 'group' ? '"groupId"=$2' : '"channelId"=$2') +
            ' AND $1::integer IS NOT NULL';
      await client.query(
        `DELETE FROM {{attachments}} WHERE ${attachmentScope}
        AND "createdAt"<($3::timestamptz + interval '1 millisecond')
        AND ($4::text IS NULL OR "messageId"::text=$4)`,
        [user.id, target, cutoff, body.messageId ?? null],
      );
      const notifications = [];
      if (kind === 'direct') {
        notifications.push({ room: 'user:' + user.id, deletion });
        if (String(user.id) !== String(target))
          notifications.push({
            room: 'user:' + target,
            deletion: { ...deletion, chatId: String(user.id) },
          });
      } else if (kind === 'channel') {
        notifications.push({ room: body.chatId, deletion });
      } else {
        const recipients = new Set([String(user.id), ...members]);
        for (const { document } of removed) {
          recipients.add(document.from);
          for (const copy of document.copies || []) recipients.add(copy.to);
        }
        for (const recipient of recipients)
          notifications.push({ room: 'user:' + recipient, deletion });
      }
      // Notifications and content deletion commit together; emit only after commit.
      await client.query(
        `INSERT INTO {{chat_deletions}} (room, document, "expiresAt")
        SELECT item->>'room', item->'deletion', $2 FROM jsonb_array_elements($1::jsonb) item`,
        [JSON.stringify(notifications), new Date(cutoff.getTime() + HOUR)],
      );
      return { success: true, deletion, notifications };
    });
  }

  async function replay(socket, room) {
    let after = '0';
    while (socket.connected) {
      const rows = (
        await db.query(
          `SELECT sequence, document FROM {{chat_deletions}}
        WHERE room=$1 AND sequence>$2 AND "expiresAt">now() ORDER BY sequence LIMIT 500`,
          [room, after],
        )
      ).rows;
      for (const row of rows) socket.emit('CHAT_DELETED', row.document);
      if (rows.length < 500) break;
      after = rows[rows.length - 1].sequence;
    }
  }
  return { remove, replay };
}
module.exports = { createDeletions };
