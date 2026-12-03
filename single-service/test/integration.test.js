'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const jwt = require('jsonwebtoken');
const { io } = require('socket.io-client');
const { loadConfig } = require('../src/config');
const { createDatabase } = require('../src/db');
const { migrate } = require('../src/migrate');
const { createApplication } = require('../src/app');
const { cleanup } = require('../src/cleanup');

test(
  'single-service REST, GraphQL, files and Socket.IO against PostgreSQL',
  {
    skip: !process.env.TEST_DATABASE_URL,
    timeout: 90000,
  },
  async (t) => {
    const schema = 'test_mess_' + randomBytes(6).toString('hex');
    const config = loadConfig({
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      DB_SCHEMA: schema,
      JWT_SECRET: randomBytes(32).toString('hex'),
      ISSUER_ID: 'integration-test',
      PORT: '0',
      CORS_ORIGINS: '*',
      ACCOUNT_CREATES_PER_HOUR: '1000',
    });
    const db = createDatabase(config);
    let service, base;
    const sockets = [];
    async function start() {
      service = createApplication(db, config);
      await new Promise((resolve) =>
        service.server.listen(0, '127.0.0.1', resolve),
      );
      base = 'http://127.0.0.1:' + service.server.address().port;
    }
    async function request(
      method,
      url,
      user,
      body,
      status = 200,
      headers = {},
    ) {
      const options = {
        method,
        headers: {
          ...headers,
          ...(user ? { Authorization: 'Bearer ' + user.access_token } : {}),
        },
      };
      if (body !== undefined) {
        options.body =
          typeof body === 'object' &&
          !Buffer.isBuffer(body) &&
          !(body instanceof FormData)
            ? JSON.stringify(body)
            : body;
        if (typeof options.body === 'string')
          options.headers['Content-Type'] = 'application/json';
      }
      const response = await fetch(base + url, options);
      const text = await response.text();
      assert.equal(response.status, status, `${method} ${url}: ${text}`);
      return text &&
        response.headers.get('content-type')?.includes('application/json')
        ? JSON.parse(text)
        : text;
    }
    const ack = (socket, event, body) =>
      socket.timeout(5000).emitWithAck(event, body);
    async function connect(user, deletionEvents = []) {
      const socket = io(base, {
        transports: ['websocket'],
        auth: { token: user.access_token },
        autoConnect: false,
        reconnection: false,
      });
      socket.on('CHAT_DELETED', (event) => deletionEvents.push(event));
      sockets.push(socket);
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
        socket.connect();
      });
      return socket;
    }
    const encrypted = {
      type: 3,
      // Exercise actual binary-string storage, not only printable placeholders.
      body: Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString(
        'latin1',
      ),
      registrationId: 1,
    };
    let a,
      b,
      c,
      sa,
      sb,
      sc,
      group,
      channel,
      firstGroupId,
      privateBody,
      privateDelivery;
    try {
      await migrate(db, schema);
      await migrate(db, schema); // Migrations are repeatable, not schema synchronization.
      await start();
      await t.test(
        'HTTP and GraphQL reject invalid tokens before serving data',
        async () => {
          await request('GET', '/health', null);
          a = await request('POST', '/users', null, undefined, 201);
          b = await request('POST', '/users', null, undefined, 201);
          c = await request('POST', '/users', null, undefined, 201);
          for (const url of [
            '/users/profile',
            '/channels/mine',
            '/groups',
            '/files/000000000000000000000001',
          ])
            await request('GET', url, null, undefined, 401);
          await request(
            'POST',
            '/graphql',
            null,
            { query: '{searchUsers(name:""){total}}' },
            401,
          );
          for (const access_token of [
            a.access_token + 'x',
            jwt.sign({ sub: a.user.id, iss: 'wrong' }, config.secret, {
              expiresIn: 60,
            }),
            jwt.sign({ sub: a.user.id, iss: config.issuer }, config.secret, {
              expiresIn: -1,
            }),
            jwt.sign({ sub: a.user.id, iss: config.issuer }, config.secret),
          ]) {
            await request(
              'GET',
              '/users/profile',
              { access_token },
              undefined,
              401,
            );
          }
        },
      );
      await t.test(
        'profiles, contacts and normalized avatars retain existing REST contracts',
        async () => {
          await request('PATCH', '/users', a, { name: 'Alice %_' });
          await request('PATCH', '/users', b, { name: 'Bob' });
          await request(
            'POST',
            '/users/contacts/' + b.user.id,
            a,
            undefined,
            201,
          );
          assert.equal(
            (await request('GET', '/users/contacts', a))[0].id,
            b.user.id,
          );
          const png = await require('sharp')({
            create: { width: 2, height: 2, channels: 3, background: '#ff0000' },
          })
            .png()
            .toBuffer();
          const form = new FormData();
          form.append(
            'image',
            new Blob([png], { type: 'image/png' }),
            'avatar.png',
          );
          const user = await request('POST', '/users/avatar', a, form);
          assert.match(user.avatar, /^data:image\/jpeg;base64,/);
          assert.equal(
            (await request('GET', `/users/${a.user.id}/avatar`, b)).avatar,
            user.avatar,
          );
          assert.equal(
            (await request('POST', '/users/heartbeat', a)).user.id,
            a.user.id,
          );
          sa = await connect(a);
          sb = await connect(b);
          sc = await connect(c);
        },
      );
      await t.test(
        'Socket.IO handshake and every later event verify account state',
        async () => {
          const invalid = io(base, {
            transports: ['websocket'],
            auth: { token: 'forged' },
            autoConnect: false,
            reconnection: false,
          });
          sockets.push(invalid);
          await new Promise((resolve, reject) => {
            invalid.once('connect_error', resolve);
            invalid.once('connect', () =>
              reject(Error('forged token connected')),
            );
            invalid.connect();
          });
          const disposable = await request(
              'POST',
              '/users',
              null,
              undefined,
              201,
            ),
            socket = await connect(disposable);
          await db.query(
            'UPDATE {{users}} SET "expiresAt"=now()-interval \'1 second\' WHERE id=$1',
            [disposable.user.id],
          );
          const result = await ack(socket, 'HEARTBEAT', null);
          assert.equal(result.success, false);
          await request('GET', '/users/profile', disposable, undefined, 401);
        },
      );
      await t.test(
        'Signal prekeys are consumed atomically and identity changes are rejected',
        async () => {
          const bundle = {
            registrationId: 1,
            identityKey: 'identity-key',
            signedPreKey: { id: 1, key: 'signed-key', signature: 'signature' },
            oneTimePreKeys: Array.from({ length: 10 }, (_, i) => ({
              id: i + 1,
              key: 'prekey-' + i,
            })),
          };
          assert.equal(
            (await ack(sb, 'register_keys', { bundle })).success,
            true,
          );
          const fetched = await Promise.all(
            Array.from({ length: 10 }, () =>
              ack(sa, 'get_bundle', String(b.user.id)),
            ),
          );
          assert.equal(
            new Set(fetched.map((result) => result.oneTimePreKey.id)).size,
            10,
          );
          assert.equal(
            (await ack(sa, 'get_bundle', String(b.user.id))).oneTimePreKey,
            null,
          );
          assert.equal(
            (
              await ack(sb, 'register_keys', {
                bundle: { ...bundle, identityKey: 'changed' },
              })
            ).success,
            false,
          );
          assert.equal(
            (
              await ack(sa, 'UPLOAD_PREKEYS', {
                userId: b.user.id,
                oneTimePreKeys: [{ id: 11, key: 'x' }],
              })
            ).success,
            false,
          );
          assert.equal(
            (
              await ack(sb, 'UPLOAD_PREKEYS', {
                oneTimePreKeys: [{ id: 11, key: 'x' }],
              })
            ).success,
            true,
          );
          assert.equal(
            (
              await ack(sb, 'UPLOAD_PREKEYS', {
                oneTimePreKeys: [{ id: 11, key: 'x' }],
              })
            ).success,
            false,
          );
        },
      );
      await t.test(
        'direct messages preserve ciphertext, deduplicate, and restrict acknowledgments',
        async () => {
          privateBody = {
            id: randomUUID(),
            to: String(b.user.id),
            type: 'TEXT',
            payload: encrypted,
          };
          const incoming = new Promise((resolve) =>
            sb.once('MESSAGE', resolve),
          );
          const sent = await ack(sa, 'MESSAGE', privateBody),
            received = await incoming;
          assert.equal(sent.success, true);
          privateDelivery = sent.deliveryId;
          assert.deepEqual(received.payload, encrypted);
          assert.equal(received.from, String(a.user.id));
          assert.equal(
            (await ack(sa, 'MESSAGE', privateBody)).deliveryId,
            privateDelivery,
          );
          assert.equal(
            (
              await ack(sa, 'MESSAGE', {
                ...privateBody,
                to: String(c.user.id),
              })
            ).success,
            false,
          );
          assert.equal(
            (await ack(sc, 'ACK_MESSAGE', privateDelivery)).success,
            true,
          );
          assert.equal((await service.messages.pending(b.user.id)).length, 1);
        },
      );
      await t.test(
        'PostgreSQL GraphQL search handles literal wildcards, numeric pages and expiry',
        async () => {
          const result = await request('POST', '/graphql', a, {
            query:
              'query($name:String!){searchUsers(name:$name){data{id name} total nextCursor}}',
            variables: { name: '%_' },
          });
          assert.equal(result.data.searchUsers.total, 1);
          assert.equal(result.data.searchUsers.data[0].id, String(a.user.id));
          const first = await request('POST', '/graphql', a, {
            query: '{searchUsers(name:"",limit:1){data{id} nextCursor total}}',
          });
          const next = await request('POST', '/graphql', a, {
            query:
              'query($cursor:[String!]){searchUsers(name:"",limit:1,cursor:$cursor){data{id}}}',
            variables: { cursor: first.data.searchUsers.nextCursor },
          });
          assert.notEqual(
            first.data.searchUsers.data[0].id,
            next.data.searchUsers.data[0].id,
          );
        },
      );
      await t.test(
        'private groups validate current membership and replay only recipient snapshots',
        async () => {
          group = await request(
            'POST',
            '/groups',
            a,
            { name: 'Private group', description: 'Testing' },
            201,
          );
          await request(
            'POST',
            `/groups/${group.id}/members/${b.user.id}`,
            a,
            undefined,
            201,
          );
          const grant = await request('GET', `/groups/${group.id}/grant`, a);
          firstGroupId = randomUUID();
          const body = {
            groupId: group.id,
            id: firstGroupId,
            version: grant.version,
            ticket: grant.ticket,
            copies: [{ to: String(b.user.id), payload: encrypted }],
          };
          assert.equal((await ack(sa, 'GROUP_SEND', body)).success, true);
          const forB = await request('GET', `/groups/${group.id}/grant`, b);
          const history = await ack(sb, 'GROUP_HISTORY', {
            groupId: group.id,
            ticket: forB.ticket,
          });
          assert.equal(history.items[0].id, firstGroupId);
          assert.deepEqual(history.items[0].payload, encrypted);
          await request(
            'POST',
            `/groups/${group.id}/members/${c.user.id}`,
            a,
            undefined,
            201,
          );
          assert.equal(
            (await ack(sa, 'GROUP_SEND', { ...body, id: randomUUID() }))
              .success,
            false,
          );
          const forC = await request('GET', `/groups/${group.id}/grant`, c);
          assert.deepEqual(
            (
              await ack(sc, 'GROUP_HISTORY', {
                groupId: group.id,
                ticket: forC.ticket,
              })
            ).items,
            [],
          );
          await request(
            'DELETE',
            `/groups/${group.id}/members/${b.user.id}`,
            a,
          );
          assert.equal(
            (
              await ack(sb, 'GROUP_HISTORY', {
                groupId: group.id,
                ticket: forB.ticket,
              })
            ).success,
            false,
          );
        },
      );
      await t.test(
        'channels enforce ownership and deliver broadcasts to subscribed sockets',
        async () => {
          channel = await request(
            'POST',
            '/channels',
            a,
            { name: 'Public News' },
            201,
          );
          await request(
            'POST',
            `/channels/${channel.id}/subscribe`,
            b,
            undefined,
            201,
          );
          for (const [user, socket] of [
            [a, sa],
            [b, sb],
          ])
            assert.equal(
              (
                await ack(
                  socket,
                  'CHANNEL_SYNC',
                  await request('GET', '/channels/subscriptions', user),
                )
              ).success,
              true,
            );
          const incoming = new Promise((resolve) =>
            sb.once('CHANNEL_POST', resolve),
          );
          const body = {
            channelId: channel.id,
            id: randomUUID(),
            message: 'Hello',
          };
          const post = await ack(sa, 'CHANNEL_PUBLISH', body);
          assert.equal(post.success, true);
          assert.equal((await incoming).message, 'Hello');
          assert.equal(
            (await ack(sb, 'CHANNEL_PUBLISH', { ...body, id: randomUUID() }))
              .success,
            false,
          );
          assert.equal(
            (await ack(sb, 'CHANNEL_HISTORY', { channelId: channel.id }))
              .items[0].message,
            'Hello',
          );
          const search = await request('POST', '/graphql', b, {
            query: '{searchChannels(name:"news"){items{id subscriberCount}}}',
          });
          assert.deepEqual(search.data.searchChannels.items, [
            { id: channel.id, subscriberCount: 2 },
          ]);
        },
      );
      await t.test(
        'deletion events remove SQL history, enforce scope and replay after reconnect',
        async () => {
          const a = await request('POST', '/users', null, undefined, 201);
          const b = await request('POST', '/users', null, undefined, 201);
          const c = await request('POST', '/users', null, undefined, 201);
          const sa = await connect(a),
            sc = await connect(c);
          let sb = await connect(b);
          const messageId = randomUUID(),
            unrelatedId = randomUUID();
          await ack(sa, 'MESSAGE', {
            id: messageId,
            to: String(b.user.id),
            payload: encrypted,
          });
          await ack(sa, 'MESSAGE', {
            id: unrelatedId,
            to: String(c.user.id),
            payload: encrypted,
          });
          const incoming = new Promise((resolve) =>
            sa.once('CHAT_DELETED', resolve),
          );
          const accepted = await ack(sb, 'DELETE_CHAT', {
            chatId: String(a.user.id),
            messageId,
          });
          assert.equal(accepted.success, true);
          assert.equal((await incoming).chatId, String(b.user.id));
          assert.equal(
            (
              await db.query(
                'SELECT * FROM {{messages}} WHERE "messageId"=$1',
                [messageId],
              )
            ).rows.length,
            0,
          );
          assert.equal(
            (
              await db.query(
                'SELECT * FROM {{messages}} WHERE "messageId"=$1',
                [unrelatedId],
              )
            ).rows.length,
            1,
          );
          sb.disconnect();
          const old = randomUUID();
          await ack(sa, 'MESSAGE', {
            id: old,
            to: String(b.user.id),
            payload: encrypted,
          });
          const cleared = await ack(sa, 'DELETE_CHAT', {
            chatId: String(b.user.id),
          });
          assert.equal(cleared.success, true);
          const replayed = [];
          sb = await connect(b, replayed);
          // A history request runs through the server after its connection replay begins.
          await ack(sb, 'HEARTBEAT');
          for (
            let attempt = 0;
            attempt < 50 &&
            !replayed.some((event) => event.cutoff === cleared.deletion.cutoff);
            attempt++
          )
            await new Promise((resolve) => setTimeout(resolve, 10));
          assert.ok(
            replayed.some(
              (event) =>
                event.chatId === String(a.user.id) &&
                event.cutoff === cleared.deletion.cutoff,
            ),
          );
          assert.equal(
            (
              await db.query(
                'SELECT * FROM {{messages}} WHERE "messageId"=$1',
                [old],
              )
            ).rows.length,
            0,
          );
          const newer = randomUUID();
          await ack(sa, 'MESSAGE', {
            id: newer,
            to: String(b.user.id),
            payload: encrypted,
          });
          assert.equal(
            (
              await db.query(
                'SELECT * FROM {{messages}} WHERE "messageId"=$1',
                [newer],
              )
            ).rows.length,
            1,
          );

          const ownGroup = await request(
            'POST',
            '/groups',
            a,
            { name: 'Deletion group' },
            201,
          );
          for (const member of [b, c])
            await request(
              'POST',
              '/groups/' + ownGroup.id + '/members/' + member.user.id,
              a,
              undefined,
              201,
            );
          const grant = await request(
            'GET',
            '/groups/' + ownGroup.id + '/grant',
            a,
          );
          const groupMessageId = randomUUID();
          assert.equal(
            (
              await ack(sa, 'GROUP_SEND', {
                id: groupMessageId,
                groupId: ownGroup.id,
                ticket: grant.ticket,
                version: grant.version,
                copies: [b, c].map((member) => ({
                  to: String(member.user.id),
                  payload: encrypted,
                })),
              })
            ).success,
            true,
          );
          const oldGrant = await request(
            'GET',
            '/groups/' + ownGroup.id + '/grant',
            c,
          );
          await request(
            'DELETE',
            '/groups/' + ownGroup.id + '/members/' + c.user.id,
            a,
          );
          assert.equal(
            (
              await ack(sc, 'DELETE_CHAT', {
                chatId: 'group:' + ownGroup.id,
                ticket: oldGrant.ticket,
              })
            ).success,
            false,
          );
          assert.equal(
            (
              await ack(sa, 'DELETE_CHAT', {
                chatId: 'group:' + ownGroup.id,
                ticket: grant.ticket,
              })
            ).success,
            false,
          );
          const fresh = await request(
            'GET',
            '/groups/' + ownGroup.id + '/grant',
            a,
          );
          const historicalRecipient = new Promise((resolve) =>
            sc.once('CHAT_DELETED', resolve),
          );
          assert.equal(
            (
              await ack(sa, 'DELETE_CHAT', {
                chatId: 'group:' + ownGroup.id,
                ticket: fresh.ticket,
              })
            ).success,
            true,
          );
          assert.equal(
            (await historicalRecipient).chatId,
            'group:' + ownGroup.id,
          );
          assert.equal(
            (
              await db.query('SELECT * FROM {{messages}} WHERE "groupId"=$1', [
                ownGroup.id,
              ])
            ).rows.length,
            0,
          );

          const ownChannel = await request(
            'POST',
            '/channels',
            a,
            { name: 'Deletion channel' },
            201,
          );
          await request(
            'POST',
            '/channels/' + ownChannel.id + '/subscribe',
            b,
            undefined,
            201,
          );
          for (const [user, socket] of [
            [a, sa],
            [b, sb],
          ])
            assert.equal(
              (
                await ack(
                  socket,
                  'CHANNEL_SYNC',
                  await request('GET', '/channels/subscriptions', user),
                )
              ).success,
              true,
            );
          const postId = randomUUID();
          assert.equal(
            (
              await ack(sa, 'CHANNEL_PUBLISH', {
                channelId: ownChannel.id,
                id: postId,
                message: 'Remove me',
              })
            ).success,
            true,
          );
          assert.equal(
            (
              await ack(sb, 'DELETE_CHAT', {
                chatId: 'channel:' + ownChannel.id,
                messageId: postId,
              })
            ).success,
            false,
          );
          const broadcast = new Promise((resolve) =>
            sb.once('CHAT_DELETED', resolve),
          );
          assert.equal(
            (
              await ack(sa, 'DELETE_CHAT', {
                chatId: 'channel:' + ownChannel.id,
                messageId: postId,
              })
            ).success,
            true,
          );
          assert.equal((await broadcast).messageId, postId);
          assert.deepEqual(
            (await ack(sb, 'CHANNEL_HISTORY', { channelId: ownChannel.id }))
              .items,
            [],
          );
          for (const user of [a, b, c])
            await request('DELETE', '/users', user, undefined, 204);
        },
      );
      await t.test(
        '1 MB attachments enforce account access, grants, scope and expiry',
        async () => {
          const messageId = randomUUID(),
            bytes = Buffer.alloc(128, 7);
          const file = await request(
            'POST',
            `/files?recipientId=${b.user.id}&messageId=${messageId}&mediaType=image%2Fpng`,
            a,
            bytes,
            201,
            { 'Content-Type': 'application/octet-stream' },
          );
          const download = await fetch(base + '/files/' + file.id, {
            headers: { Authorization: 'Bearer ' + b.access_token },
          });
          assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
          await request('GET', '/files/' + file.id, c, undefined, 404);
          await request(
            'POST',
            `/files?recipientId=${b.user.id}&messageId=${messageId}&mediaType=image%2Fpng`,
            a,
            bytes,
            409,
            { 'Content-Type': 'application/octet-stream' },
          );
          await request(
            'POST',
            `/files?recipientId=${b.user.id}&messageId=${randomUUID()}&mediaType=image%2Fpng`,
            a,
            Buffer.alloc(1048593),
            413,
            { 'Content-Type': 'application/octet-stream' },
          );
          assert.equal(
            (
              await ack(sa, 'MESSAGE', {
                id: messageId,
                to: String(c.user.id),
                type: 'IMAGE',
                attachmentId: file.id,
                payload: encrypted,
              })
            ).success,
            false,
          );
          assert.equal(
            (
              await ack(sa, 'MESSAGE', {
                id: messageId,
                to: String(b.user.id),
                type: 'IMAGE',
                attachmentId: file.id,
                payload: encrypted,
              })
            ).success,
            true,
          );
          await db.query(
            'UPDATE {{attachments}} SET "expiresAt"=now()-interval \'1 second\' WHERE id=$1',
            [file.id],
          );
          await request('GET', '/files/' + file.id, b, undefined, 404);
          const png = await require('sharp')({
            create: { width: 2, height: 2, channels: 3, background: '#ff0000' },
          })
            .png()
            .toBuffer();
          const grant = await request('GET', '/channels/subscriptions', a),
            publicId = randomUUID();
          const route = `/files?channelId=${channel.id}&messageId=${publicId}&mediaType=image%2Fpng`;
          await request('POST', route, b, png, 403, {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Grant': grant.ticket,
          });
          const publicFile = await request('POST', route, a, png, 201, {
            'Content-Type': 'application/octet-stream',
            'X-Upload-Grant': grant.ticket,
          });
          assert.equal(
            (
              await ack(sa, 'CHANNEL_PUBLISH', {
                channelId: channel.id,
                id: publicId,
                message: 'Photo',
                attachmentId: publicFile.id,
              })
            ).success,
            true,
          );
          const groupGrant = await request(
              'GET',
              `/groups/${group.id}/grant`,
              a,
            ),
            groupMessage = randomUUID();
          const groupFile = await request(
            'POST',
            `/files?groupId=${group.id}&messageId=${groupMessage}&mediaType=image%2Fpng`,
            a,
            bytes,
            201,
            {
              'Content-Type': 'application/octet-stream',
              'X-Upload-Grant': groupGrant.ticket,
            },
          );
          assert.equal(
            (
              await ack(sa, 'GROUP_SEND', {
                groupId: group.id,
                id: groupMessage,
                version: groupGrant.version,
                ticket: groupGrant.ticket,
                attachmentId: groupFile.id,
                copies: [{ to: String(c.user.id), payload: encrypted }],
              })
            ).success,
            true,
          );
          await request('GET', '/files/' + groupFile.id, c);
          await request('GET', '/files/' + groupFile.id, b, undefined, 404);
        },
      );
      await t.test(
        'restart retains messages and keys; ACK and cleanup remove only authorized expired data',
        async () => {
          for (const socket of sockets) socket.disconnect();
          await service.close();
          await start();
          assert.equal(
            (await service.messages.pending(b.user.id))[0]._id,
            privateDelivery,
          );
          assert.equal(
            (await service.keys.take(b.user.id)).oneTimePreKey.id,
            11,
          );
          sb = await connect(b);
          assert.equal(
            (await ack(sb, 'ACK_MESSAGE', privateDelivery)).success,
            true,
          );
          assert.ok(
            !(await service.messages.pending(b.user.id)).some(
              (row) => row._id === privateDelivery,
            ),
          );
          await db.query(
            'UPDATE {{messages}} SET "expiresAt"=now()-interval \'1 second\'',
          );
          assert.deepEqual(await service.messages.pending(b.user.id), []);
          await cleanup(db);
          assert.equal(
            (
              await db.query(
                'SELECT count(*)::integer AS count FROM {{messages}}',
              )
            ).rows[0].count,
            0,
          );
          await request('DELETE', '/users', a, undefined, 204);
          await request('GET', '/users/profile', a, undefined, 401);
          assert.equal(
            (
              await db.query(
                'SELECT count(*)::integer AS count FROM {{groups}}',
              )
            ).rows[0].count,
            0,
          );
          assert.equal(
            (
              await db.query(
                'SELECT count(*)::integer AS count FROM {{channels}}',
              )
            ).rows[0].count,
            0,
          );
          assert.equal(
            (
              await db.query(
                'SELECT count(*)::integer AS count FROM {{attachments}}',
              )
            ).rows[0].count,
            0,
          );
        },
      );
    } finally {
      for (const socket of sockets) socket.disconnect();
      if (service) await service.close();
      // The name is generated above, never supplied by the environment.
      if (!/^test_mess_[a-f0-9]{12}$/.test(schema))
        throw Error('Unsafe test schema');
      await db.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await db.close();
    }
  },
);
