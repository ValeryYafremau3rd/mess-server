'use strict';
const http = require('node:http');
const express = require('express');
const multer = require('multer');
const { createAuth } = require('./auth');
const { mountAccounts } = require('./accounts');
const { createCommunities } = require('./communities');
const { createFiles } = require('./files');
const { createKeys } = require('./keys');
const { createMessages } = require('./messages');
const { mountSearch } = require('./search');
const { attachRealtime } = require('./realtime');
const { MAX_IMAGE_BYTES } = require('./util');

function createApplication(db, config) {
  const app = express(),
    server = http.createServer(app);
  app.disable('x-powered-by');
  app.disable('etag');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (config.origins.includes('*'))
      res.set('Access-Control-Allow-Origin', '*');
    else if (origin && config.origins.includes(origin)) {
      res.set('Access-Control-Allow-Origin', origin);
      res.vary('Origin');
    }
    res.set({
      'Access-Control-Allow-Headers':
        'Authorization, Content-Type, X-Upload-Grant',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  const auth = createAuth(db, config),
    communities = createCommunities(db, auth),
    files = createFiles(db, auth, communities);
  const keys = createKeys(db, auth),
    messages = createMessages(db, auth, communities, files);
  const io = attachRealtime(
    server,
    db,
    auth,
    communities,
    keys,
    messages,
    config,
  );
  app.locals.io = io;
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_IMAGE_BYTES,
      files: 1,
      fields: 5,
      fieldSize: 1024,
      parts: 6,
    },
  });
  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ status: 'ok' });
  });
  mountAccounts(app, db, auth, upload, config);
  communities.mount(app, upload);
  files.mount(app);
  mountSearch(app, db, auth);
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status =
      error.code === 'LIMIT_FILE_SIZE'
        ? 413
        : error.code === '23505'
          ? 409
          : error instanceof multer.MulterError
            ? 400
            : error.status || 503;
    if (status >= 500)
      console.error('Request failed:', error.code || 'internal');
    res
      .status(status)
      .json({
        error:
          status === 413
            ? 'Image must be at most 1 MB'
            : error.code === '23505'
              ? 'Only one image is allowed per message'
              : status >= 500
                ? 'Service temporarily unavailable'
                : error.message,
      });
  });
  return {
    app,
    server,
    io,
    auth,
    communities,
    files,
    keys,
    messages,
    close: () =>
      new Promise((resolve) =>
        io.close(() => {
          server.closeIdleConnections();
          resolve();
        }),
      ),
  };
}
module.exports = { createApplication };
