'use strict';
const { randomInt } = require('node:crypto');
const { ensure, id } = require('./util');
const { normalizeAvatar } = require('./images');

async function deleteAccount(client, userId) {
  // Membership changes invalidate previously issued group grants.
  await client.query(
    'UPDATE {{groups}} SET version=version+1 WHERE id IN (SELECT "groupId" FROM {{group_members}} WHERE "userId"=$1)',
    [userId],
  );
  await client.query('DELETE FROM {{users}} WHERE id=$1', [userId]);
}
function mountAccounts(app, db, auth, upload, config) {
  const creates = new Map();
  app.post('/users', async (req, res) => {
    const now = Date.now();
    for (const [ip, entry] of creates)
      if (entry.until < now) creates.delete(ip);
    const entry = creates.get(req.ip) || { count: 0, until: now + 3600000 };
    ensure(creates.size < 10000 || creates.has(req.ip), 429, 'Try again later');
    ensure(
      entry.count++ < config.accountCreatesPerHour,
      429,
      'Account creation limit reached',
    );
    creates.set(req.ip, entry);
    const name =
      ['Quiet', 'Bright', 'Silver', 'Gentle'][randomInt(4)] +
      ' ' +
      ['Fox', 'River', 'Owl', 'Cloud'][randomInt(4)] +
      ' ' +
      randomInt(10000);
    const user = (
      await db.query('INSERT INTO {{users}} (name) VALUES ($1) RETURNING *', [
        name,
      ])
    ).rows[0];
    res.status(201).json({ user, access_token: auth.sign(user) });
  });
  app.use('/users', auth.middleware);
  app.get('/users/profile', (req, res) => res.json(req.user));
  app.post('/users/heartbeat', async (req, res) => {
    const user = (
      await db.query(
        `UPDATE {{users}} SET "expiresAt"=now()+interval '1 day 60 seconds'
      WHERE id=$1 AND "expiresAt">now() RETURNING *`,
        [req.user.id],
      )
    ).rows[0];
    ensure(user, 401, 'Account expired');
    res.json({ user, access_token: auth.sign(user) });
  });
  app.patch('/users', async (req, res) => {
    const name = req.body?.name;
    ensure(
      typeof name === 'string' &&
        name.trim().length > 0 &&
        name.trim().length <= 80,
      400,
      'Use a name up to 80 characters',
    );
    res.json(
      (
        await db.query('UPDATE {{users}} SET name=$2 WHERE id=$1 RETURNING *', [
          req.user.id,
          name.trim(),
        ])
      ).rows[0],
    );
  });
  app.delete('/users', async (req, res) => {
    await db.transaction(async (client) => {
      await client.query('SELECT id FROM {{users}} WHERE id=$1 FOR UPDATE', [
        req.user.id,
      ]);
      await deleteAccount(client, req.user.id);
    });
    req.app.locals.io.in('user:' + req.user.id).disconnectSockets(true);
    res.sendStatus(204);
  });
  app.get('/users/contacts', async (req, res) =>
    res.json(
      (
        await db.query(
          `SELECT u.* FROM {{users}} u
    JOIN {{user_contacts}} c ON c."contactId"=u.id WHERE c."userId"=$1 AND u."expiresAt">now() ORDER BY u.id`,
          [req.user.id],
        )
      ).rows,
    ),
  );
  app.post('/users/contacts/:contactId', async (req, res) => {
    const target = id(req.params.contactId);
    ensure(
      target !== req.user.id && (await auth.account(target)),
      404,
      'Contact unavailable',
    );
    await db.query(
      'INSERT INTO {{user_contacts}} VALUES ($1,$2) ON CONFLICT DO NOTHING',
      [req.user.id, target],
    );
    res.status(201).json({ message: 'Contact added' });
  });
  app.delete('/users/contacts/:contactId', async (req, res) => {
    await db.query(
      'DELETE FROM {{user_contacts}} WHERE "userId"=$1 AND "contactId"=$2',
      [req.user.id, id(req.params.contactId)],
    );
    res.json({ message: 'Contact removed' });
  });
  app.post('/users/avatar', upload.single('image'), async (req, res) => {
    ensure(req.file, 400, 'Choose an image');
    const avatar = await normalizeAvatar(req.file.buffer);
    res.json(
      (
        await db.query(
          'UPDATE {{users}} SET avatar=$2 WHERE id=$1 RETURNING *',
          [req.user.id, avatar],
        )
      ).rows[0],
    );
  });
  app.delete('/users/avatar', async (req, res) =>
    res.json(
      (
        await db.query(
          'UPDATE {{users}} SET avatar=NULL WHERE id=$1 RETURNING *',
          [req.user.id],
        )
      ).rows[0],
    ),
  );
  app.get('/users/:userId/avatar', async (req, res) => {
    const user = await auth.account(req.params.userId);
    ensure(user, 404, 'User unavailable');
    res.json({ avatar: user.avatar });
  });
  app.get('/users/:userId', async (req, res) => {
    const user = await auth.account(req.params.userId);
    ensure(user, 404, 'User unavailable');
    res.json(user);
  });
  app.get('/users', async (req, res) =>
    res.json(
      (
        await db.query(
          `SELECT * FROM {{users}} u WHERE id<>$1 AND "expiresAt">now()
    AND NOT EXISTS (SELECT 1 FROM {{user_contacts}} c WHERE c."userId"=$1 AND c."contactId"=u.id) ORDER BY id DESC LIMIT 100`,
          [req.user.id],
        )
      ).rows,
    ),
  );
}
module.exports = { mountAccounts, deleteAccount };
