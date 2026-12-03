'use strict';
const path = require('node:path');
require('dotenv').config({
  path: path.resolve(__dirname, '../../.env'),
  quiet: true,
});
const { MongoClient } = require('mongodb');
const { createApp } = require('./app');
const { Pool } = require('pg');
const { loadConfig } = require('./config');

async function main() {
  const config = loadConfig();
  const client = new MongoClient(config.mongo.uri, {
    family: config.mongo.family,
    serverSelectionTimeoutMS: 5000,
  });
  await client.connect();
  const files = client.db().collection('attachments');
  await files.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  await files.createIndex({ ownerId: 1, messageId: 1 }, { unique: true });
  await files.createIndex({ recipientId: 1 });
  const accounts = new Pool(config.postgres);
  const app = createApp({
    files,
    secret: config.secret,
    issuer: config.issuer,
    lookupAccount: async (id) =>
      /^\d+$/.test(id)
        ? (
            await accounts.query(
              'SELECT id, "expiresAt" FROM users WHERE id=$1 AND "expiresAt">NOW()',
              [id],
            )
          ).rows[0] || null
        : null,
  });
  const server = app.listen(config.port, () =>
    console.log('File service listening on port ' + config.port),
  );
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      server.close(() => {
        void Promise.all([client.close(), accounts.end()]).then(() =>
          process.exit(0),
        );
      });
    });
}
main().catch((error) => {
  console.error('File service failed to start:', error.message);
  process.exit(1);
});
