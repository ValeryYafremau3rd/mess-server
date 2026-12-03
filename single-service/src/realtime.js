'use strict';
const { Server } = require('socket.io');
const { ensure } = require('./util');
const { createDeletions } = require('./deletions');

function attachRealtime(server, db, auth, communities, keys, messages, config) {
  const deletions = createDeletions(db, auth, communities);
  const io = new Server(server, {
    transports: ['websocket'],
    maxHttpBufferSize: 1200000,
    cors: { origin: config.origins.includes('*') ? '*' : config.origins },
  });
  io.use(async (socket, next) => {
    try {
      ensure(
        typeof socket.handshake.auth?.token === 'string',
        401,
        'Unauthorized',
      );
      socket.data.auth = await auth.verify(socket.handshake.auth.token);
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });
  io.on('connection', (socket) => {
    let expiryTimer, channelTimer;
    let rate = { until: Date.now() + 60000, count: 0 };
    const userId = String(socket.data.auth.user.id);
    const setExpiry = () => {
      clearTimeout(expiryTimer);
      expiryTimer = setTimeout(
        () => socket.disconnect(true),
        Math.max(
          0,
          Math.min(
            socket.data.auth.user.expiresAt.getTime(),
            socket.data.auth.claims.exp * 1000,
          ) - Date.now(),
        ),
      );
      expiryTimer.unref();
    };
    setExpiry();
    socket.join('user:' + userId);
    function on(event, handler) {
      socket.on(event, async (body, ack) => {
        // Even events without an acknowledgment callback must be authenticated.
        try {
          if (rate.until < Date.now())
            rate = { until: Date.now() + 60000, count: 0 };
          ensure(++rate.count <= 240, 429, 'Too many requests');
          socket.data.auth = await auth.verify(socket.handshake.auth.token);
          setExpiry();
          const result = await handler(socket.data.auth.user, body);
          if (typeof ack === 'function')
            ack(result === undefined ? { success: true } : result);
        } catch (error) {
          if (!error.status)
            console.error(
              'Socket request failed:',
              event,
              error.code || error.name,
            );
          const message = error.status
            ? error.message
            : 'Request temporarily unavailable';
          if (typeof ack === 'function')
            ack({ success: false, error: message });
          else socket.emit('exception', { status: 'error', message });
          if (error.status === 401) socket.disconnect(true);
        }
      });
    }
    async function notifyKeys(target) {
      const state = await keys.count(target);
      if (state && state.count < 10)
        io.to('user:' + target).emit('REQUEST_PREKEYS', {
          lastKeyId: state.lastKeyId,
        });
    }
    on('HEARTBEAT', async () => ({ success: true }));
    on('register_keys', (user, body) => keys.register(user.id, body));
    on('UPLOAD_PREKEYS', (user, body) => keys.append(user.id, body));
    on('get_bundle', async (_user, target) => {
      const result = await keys.take(target);
      await notifyKeys(String(target));
      return result;
    });
    on('MESSAGE', async (user, body) => {
      const saved = await messages.direct(user, body);
      io.to('user:' + saved.to).emit('MESSAGE', saved);
      return {
        success: true,
        deliveryId: saved._id,
        createdAt: saved.createdAt,
      };
    });
    on('ACK_MESSAGE', (user, body) => messages.acknowledge(user.id, body));
    on('DELETE_CHAT', async (user, body) => {
      const { notifications, ...result } = await deletions.remove(
        user,
        body,
        socket.data.channelGrant,
      );
      for (const { room, deletion } of notifications)
        io.to(room).emit('CHAT_DELETED', deletion);
      return result;
    });
    on('GROUP_SEND', async (user, body) => {
      const saved = await messages.group(user, body);
      for (const copy of saved.copies)
        io.to('user:' + copy.to).emit(
          'GROUP_MESSAGE',
          messages.groupEnvelope(saved, copy.to),
        );
      return {
        success: true,
        createdAt: saved.createdAt,
        expiresAt: saved.expiresAt,
      };
    });
    on('GROUP_HISTORY', (user, body) => messages.groupHistory(user, body));
    on('CHANNEL_SYNC', async (user, body) => {
      const claims = auth.verifyGrant(body?.ticket, user.id, 'channel-rooms');
      ensure(
        Array.isArray(body?.ids) &&
          Array.isArray(claims.rooms) &&
          body.ids.length === claims.rooms.length &&
          new Set(body.ids).size === body.ids.length &&
          body.ids.every(
            (id) => typeof id === 'string' && claims.rooms.includes(id),
          ),
        400,
        'Invalid subscription list',
      );
      const rows = (
        await db.query(
          `SELECT s."channelId"::text AS id FROM {{channel_subscriptions}} s JOIN {{channels}} c ON c.id=s."channelId"
        JOIN {{users}} u ON u.id=c."ownerId" WHERE s."userId"=$1 AND u."expiresAt">now()`,
          [user.id],
        )
      ).rows;
      const desired = new Set(
        rows
          .filter((row) => claims.rooms.includes(row.id))
          .map((row) => 'channel:' + row.id),
      );
      for (const room of socket.rooms)
        if (room.startsWith('channel:') && !desired.has(room))
          socket.leave(room);
      for (const room of desired) socket.join(room);
      socket.data.channelGrant = claims;
      clearTimeout(channelTimer);
      channelTimer = setTimeout(
        () => {
          for (const room of socket.rooms)
            if (room.startsWith('channel:')) socket.leave(room);
          socket.data.channelGrant = null;
          socket.emit('CHANNEL_SYNC_REQUIRED');
        },
        Math.max(0, claims.exp * 1000 - Date.now()),
      );
      channelTimer.unref();
      for (const room of desired) await deletions.replay(socket, room);
      return { success: true };
    });
    on('CHANNEL_PUBLISH', async (user, body) => {
      const post = await messages.channel(user, body, socket.data.channelGrant);
      io.to('channel:' + post.channelId).emit('CHANNEL_POST', post);
      return { success: true, post };
    });
    on('CHANNEL_HISTORY', (user, body) => messages.channelHistory(user, body));
    socket.on('disconnect', () => {
      clearTimeout(expiryTimer);
      clearTimeout(channelTimer);
    });
    // Register handlers before querying pending records: clients can register keys immediately.
    void (async () => {
      await deletions.replay(socket, 'user:' + userId);
      let after = null;
      while (socket.connected) {
        const pending = await messages.pending(userId, after);
        if (pending.length) socket.emit('PENDING_MESSAGES', pending);
        if (pending.length < 500) break;
        after = pending[pending.length - 1]._id;
      }
      const state = await keys.count(userId);
      if (!socket.connected) return;
      if (!state) socket.emit('REQUEST_REGISTRATION');
      else if (state.count < 10)
        socket.emit('REQUEST_PREKEYS', { lastKeyId: state.lastKeyId });
    })().catch(() => socket.disconnect(true));
  });
  return io;
}
module.exports = { attachRealtime };
