'use strict';

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is required`);
  return env[name];
}

function loadConfig(env = process.env) {
  return {
    mongo: {
      uri: required(env, 'MONGODB_URI'),
      family: Number(env.MONGODB_FAMILY || 0),
    },
    postgres: {
      host: required(env, 'DB_HOST'),
      port: Number(env.DB_PORT || 5432),
      database: env.DB_NAME || 'mess-db',
      user: required(env, 'DB_USERNAME'),
      password: required(env, 'DB_PASSWORD'),
      connectionTimeoutMillis: 3000,
    },
    secret: required(env, 'JWT_SECRET'),
    issuer: required(env, 'ISSUER_ID'),
    port: Number(env.FILE_PORT || 3004),
  };
}
module.exports = { loadConfig };
