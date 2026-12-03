'use strict';
const jwt = require('jsonwebtoken');
const { ensure, id } = require('./util');

function createAuth(db, config) {
  async function account(userId, client = db) {
    return (
      (
        await client.query(
          'SELECT * FROM {{users}} WHERE id=$1 AND "expiresAt">now()',
          [id(userId)],
        )
      ).rows[0] || null
    );
  }
  async function verify(token) {
    let claims;
    try {
      claims = jwt.verify(token, config.secret, {
        algorithms: ['HS256'],
        issuer: config.issuer,
      });
      ensure(
        claims &&
          Number.isFinite(claims.exp) &&
          ['number', 'string'].includes(typeof claims.sub),
        401,
        'Unauthorized',
      );
      const user = await account(claims.sub);
      ensure(user, 401, 'Account expired or deleted');
      return { user, claims };
    } catch (error) {
      if (error.code) throw error; // Database errors become unavailable, not forged-token errors.
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    }
  }
  function sign(user) {
    return jwt.sign(
      {
        sub: user.id,
        iss: config.issuer,
        exp: Math.floor(user.expiresAt.getTime() / 1000),
      },
      config.secret,
      { algorithm: 'HS256' },
    );
  }
  async function middleware(req, _res, next) {
    try {
      const token = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
      ensure(token, 401, 'Unauthorized');
      const result = await verify(token);
      req.user = result.user;
      next();
    } catch (error) {
      next(error);
    }
  }
  function grant(user, audience, details, expiresAt) {
    return jwt.sign(
      {
        ...details,
        sub: String(user.id),
        iss: `${config.issuer}/${audience}`,
        aud: audience,
        exp: Math.floor(
          Math.min(Date.now() + 300000, user.expiresAt.getTime(), expiresAt) /
            1000,
        ),
      },
      config.secret,
      { algorithm: 'HS256' },
    );
  }
  function verifyGrant(token, userId, audience) {
    try {
      const claims = jwt.verify(token, config.secret, {
        algorithms: ['HS256'],
        issuer: `${config.issuer}/${audience}`,
        audience,
      });
      ensure(claims.sub === String(userId), 403, 'Refresh permissions');
      return claims;
    } catch {
      throw Object.assign(new Error('Refresh permissions'), { status: 403 });
    }
  }
  return { account, verify, sign, middleware, grant, verifyGrant };
}
module.exports = { createAuth };
