'use strict';
const { deleteAccount } = require('./accounts');
async function cleanup(db) {
  return db.transaction(async (client) => {
    const expired = (
      await client.query(
        'SELECT id FROM {{users}} WHERE "expiresAt"<=now() ORDER BY id LIMIT 100 FOR UPDATE SKIP LOCKED',
      )
    ).rows;
    for (const user of expired) await deleteAccount(client, user.id);
    // Bound each sweep so a long sleep cannot create one huge delete transaction.
    for (const table of ['messages', 'attachments', 'chat_deletions'])
      await client.query(`DELETE FROM {{${table}}}
      WHERE ctid IN (SELECT ctid FROM {{${table}}} WHERE "expiresAt"<=now() LIMIT 1000 FOR UPDATE SKIP LOCKED)`);
    return expired.map((user) => user.id);
  });
}
module.exports = { cleanup };
