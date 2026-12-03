'use strict';
const path = require('node:path');
require('dotenv').config({
  path: path.resolve(__dirname, '../.env'),
  quiet: true,
});

function loadConfig(env = process.env) {
  const secret = env.JWT_SECRET;
  if (!secret || secret.length < 32 || secret.startsWith('replace-'))
    throw new Error('Set JWT_SECRET to at least 32 random characters');
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(env.DB_SCHEMA || 'mess_single'))
    throw new Error('Invalid DB_SCHEMA');
  const integer = (key, fallback, min, max) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max)
      throw new Error(`Invalid ${key}`);
    return value;
  };
  return {
    databaseUrl: env.DATABASE_URL,
    schema: env.DB_SCHEMA || 'mess_single',
    ssl: env.DB_SSL === 'true',
    poolMax: integer('DB_POOL_MAX', 5, 1, 20),
    secret,
    issuer: env.ISSUER_ID || 'mess-single',
    port: integer('PORT', 3000, 0, 65535),
    host: env.HOST || '0.0.0.0',
    origins: (env.CORS_ORIGINS || 'http://localhost:8081')
      .split(',')
      .map((s) => s.trim()),
    trustProxy: env.TRUST_PROXY === 'true',
    accountCreatesPerHour: integer('ACCOUNT_CREATES_PER_HOUR', 30, 1, 10000),
  };
}
module.exports = { loadConfig };
