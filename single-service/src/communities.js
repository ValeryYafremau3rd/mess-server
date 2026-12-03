'use strict';
const { ensure, id } = require('./util');
const { profile } = require('./images');

function createCommunities(db, auth) {
  async function group(userId, groupId, client = db, lock = false) {
    const row = (
      await client.query(
        `SELECT g.*, u."expiresAt" FROM {{groups}} g JOIN {{users}} u ON u.id=g."ownerId"
      WHERE g.id=$1 AND u."expiresAt">now() ${lock ? 'FOR SHARE OF g' : ''}`,
        [id(groupId)],
      )
    ).rows[0];
    ensure(row, 404, 'Group unavailable');
    const members = (
      await client.query(
        `SELECT u.id::text AS id,u.name FROM {{group_members}} m JOIN {{users}} u ON u.id=m."userId"
      WHERE m."groupId"=$1 AND u."expiresAt">now() ORDER BY u.id`,
        [row.id],
      )
    ).rows;
    ensure(
      members.some((m) => m.id === String(userId)),
      403,
      'Group members only',
    );
    return {
      ...row,
      id: String(row.id),
      ownerId: String(row.ownerId),
      isOwner: row.ownerId === Number(userId),
      members,
    };
  }
  async function channel(userId, channelId, client = db, lock = false) {
    const row = (
      await client.query(
        `SELECT c.*,u.name AS "ownerName",u."expiresAt",
      EXISTS (SELECT 1 FROM {{channel_subscriptions}} s WHERE s."channelId"=c.id AND s."userId"=$2) AS subscribed,
      (SELECT count(*)::integer FROM {{channel_subscriptions}} s JOIN {{users}} member ON member.id=s."userId"
        WHERE s."channelId"=c.id AND member."expiresAt">now()) AS "subscriberCount"
      FROM {{channels}} c JOIN {{users}} u ON u.id=c."ownerId" WHERE c.id=$1 AND u."expiresAt">now()
      ${lock ? 'FOR SHARE OF c' : ''}`,
        [id(channelId), id(userId)],
      )
    ).rows[0];
    ensure(row, 404, 'Channel unavailable');
    return {
      ...row,
      id: String(row.id),
      ownerId: String(row.ownerId),
      isOwner: row.ownerId === Number(userId),
    };
  }
  function mount(app, upload) {
    app.use('/groups', auth.middleware);
    app.use('/channels', auth.middleware);
    app.get('/groups', async (req, res) => {
      const rows = (
        await db.query(
          `SELECT g.*,u."expiresAt" FROM {{groups}} g JOIN {{group_members}} m ON m."groupId"=g.id
        JOIN {{users}} u ON u.id=g."ownerId" WHERE m."userId"=$1 AND u."expiresAt">now() ORDER BY g.id DESC LIMIT 100`,
          [req.user.id],
        )
      ).rows;
      res.json({
        items: rows.map((row) => ({
          ...row,
          id: String(row.id),
          ownerId: String(row.ownerId),
          isOwner: row.ownerId === req.user.id,
        })),
      });
    });
    app.get('/groups/:id/grant', async (req, res) => {
      const current = await group(req.user.id, req.params.id);
      const ticket = auth.grant(
        req.user,
        'group-messages',
        {
          groupId: current.id,
          version: current.version,
          members: current.members,
          groupExpiresAt: current.expiresAt.toISOString(),
        },
        current.expiresAt.getTime(),
      );
      res.json({ ...current, ticket });
    });
    app.get('/groups/:id', async (req, res) =>
      res.json(await group(req.user.id, req.params.id)),
    );
    for (const kind of ['groups', 'channels']) {
      const membership =
        kind === 'groups' ? 'group_members' : 'channel_subscriptions';
      const column = kind === 'groups' ? 'groupId' : 'channelId';
      const view = kind === 'groups' ? group : channel;
      app.post('/' + kind, upload.single('image'), async (req, res) => {
        const details = await profile(req.body, req.file);
        const created = await db.transaction(async (client) => {
          const row = (
            await client.query(
              `INSERT INTO {{${kind}}} (name,description,logo,"ownerId") VALUES ($1,$2,$3,$4) RETURNING id`,
              [details.name, details.description, details.logo, req.user.id],
            )
          ).rows[0];
          await client.query(
            `INSERT INTO {{${membership}}} ("${column}","userId") VALUES ($1,$2)`,
            [row.id, req.user.id],
          );
          return row.id;
        });
        res.status(201).json(await view(req.user.id, created));
      });
      app.patch(
        '/' + kind + '/:id',
        upload.single('image'),
        async (req, res) => {
          const current = await view(req.user.id, req.params.id);
          ensure(current.isOwner, 403, 'Only the owner can edit');
          const details = await profile(req.body, req.file, current);
          await db.query(
            `UPDATE {{${kind}}} SET name=$2,description=$3,logo=$4 WHERE id=$1 AND "ownerId"=$5`,
            [
              current.id,
              details.name,
              details.description,
              details.logo,
              req.user.id,
            ],
          );
          res.json(await view(req.user.id, current.id));
        },
      );
      app.delete('/' + kind + '/:id', async (req, res) => {
        const current = await view(req.user.id, req.params.id);
        ensure(current.isOwner, 403, 'Only the owner can delete');
        await db.query(`DELETE FROM {{${kind}}} WHERE id=$1 AND "ownerId"=$2`, [
          current.id,
          req.user.id,
        ]);
        if (kind === 'channels')
          req.app.locals.io
            .in('channel:' + current.id)
            .socketsLeave('channel:' + current.id);
        res.json({ success: true });
      });
    }
    async function changeMember(req, res, remove) {
      const groupId = id(req.params.id),
        target = id(
          req.params.userId === 'me' ? req.user.id : req.params.userId,
        );
      await db.transaction(async (client) => {
        await client.query('SELECT id FROM {{groups}} WHERE id=$1 FOR UPDATE', [
          groupId,
        ]);
        const current = await group(req.user.id, groupId, client);
        if (remove) {
          ensure(
            target === req.user.id || current.isOwner,
            403,
            'Only the owner can remove another member',
          );
          ensure(
            String(target) !== current.ownerId,
            400,
            'The owner must delete the group instead',
          );
          const deleted = await client.query(
            'DELETE FROM {{group_members}} WHERE "groupId"=$1 AND "userId"=$2',
            [groupId, target],
          );
          if (deleted.rowCount)
            await client.query(
              'UPDATE {{groups}} SET version=version+1 WHERE id=$1',
              [groupId],
            );
        } else {
          ensure(
            await auth.account(target, client),
            404,
            'Account unavailable',
          );
          if (current.members.some((m) => m.id === String(target))) return;
          ensure(
            current.members.length < 20,
            400,
            'Groups support up to 20 members',
          );
          await client.query(
            'INSERT INTO {{group_members}} VALUES ($1,$2) ON CONFLICT DO NOTHING',
            [groupId, target],
          );
          await client.query(
            'UPDATE {{groups}} SET version=version+1 WHERE id=$1',
            [groupId],
          );
        }
      });
      res
        .status(remove ? 200 : 201)
        .json(remove ? { success: true } : await group(req.user.id, groupId));
    }
    app.post('/groups/:id/members/:userId', (req, res) =>
      changeMember(req, res, false),
    );
    app.delete('/groups/:id/members/:userId', (req, res) =>
      changeMember(req, res, true),
    );
    app.get('/channels/mine', async (req, res) => {
      const cursor = req.query.cursor == null ? null : id(req.query.cursor);
      const rows = (
        await db.query(
          `SELECT c.*,u.name AS "ownerName",u."expiresAt",true AS subscribed,
        (SELECT count(*)::integer FROM {{channel_subscriptions}} subs JOIN {{users}} member ON member.id=subs."userId"
          WHERE subs."channelId"=c.id AND member."expiresAt">now()) AS "subscriberCount"
        FROM {{channels}} c JOIN {{channel_subscriptions}} s ON s."channelId"=c.id
        JOIN {{users}} u ON u.id=c."ownerId" WHERE s."userId"=$1 AND u."expiresAt">now()
        AND ($2::integer IS NULL OR c.id<$2) ORDER BY c.id DESC LIMIT 51`,
          [req.user.id, cursor],
        )
      ).rows;
      res.json({
        items: rows
          .slice(0, 50)
          .map((row) => ({
            ...row,
            id: String(row.id),
            ownerId: String(row.ownerId),
            isOwner: row.ownerId === req.user.id,
          })),
        nextCursor: rows.length > 50 ? String(rows[49].id) : null,
      });
    });
    app.get('/channels/subscriptions', async (req, res) => {
      const rows = (
        await db.query(
          `SELECT c.id,c."ownerId",u.name,u."expiresAt" FROM {{channels}} c JOIN {{users}} u ON u.id=c."ownerId"
        JOIN {{channel_subscriptions}} s ON s."channelId"=c.id WHERE s."userId"=$1 AND u."expiresAt">now()`,
          [req.user.id],
        )
      ).rows;
      const ids = rows.map((row) => String(row.id));
      const publishers = rows
        .filter((row) => row.ownerId === req.user.id)
        .map((row) => ({
          id: String(row.id),
          name: row.name,
          expiresAt: row.expiresAt.toISOString(),
        }));
      const expiresAt = Math.min(
        Date.now() + 300000,
        req.user.expiresAt.getTime(),
        ...rows.map((row) => row.expiresAt.getTime()),
      );
      res.json({
        ids,
        ticket: auth.grant(
          req.user,
          'channel-rooms',
          { rooms: ids, publishers },
          expiresAt,
        ),
        expiresAt: new Date(expiresAt).toISOString(),
      });
    });
    app.get('/channels/:id', async (req, res) =>
      res.json(await channel(req.user.id, req.params.id)),
    );
    app.post('/channels/:id/subscribe', async (req, res) => {
      const current = await channel(req.user.id, req.params.id);
      await db.query(
        'INSERT INTO {{channel_subscriptions}} VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [current.id, req.user.id],
      );
      res.status(201).json(await channel(req.user.id, current.id));
    });
    app.delete('/channels/:id/subscribe', async (req, res) => {
      const current = await channel(req.user.id, req.params.id);
      ensure(!current.isOwner, 400, 'The owner stays subscribed');
      await db.query(
        'DELETE FROM {{channel_subscriptions}} WHERE "channelId"=$1 AND "userId"=$2',
        [current.id, req.user.id],
      );
      req.app.locals.io
        .in('user:' + req.user.id)
        .socketsLeave('channel:' + current.id);
      res.json(await channel(req.user.id, current.id));
    });
  }
  return { group, channel, mount };
}
module.exports = { createCommunities };
