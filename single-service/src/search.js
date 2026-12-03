'use strict';
const { buildSchema, graphql, parse, visit } = require('graphql');
const { ensure, id } = require('./util');
const schema = buildSchema(`
  scalar DateTime
  type User {id:ID!,name:String!}
  type PaginatedUserResponse {data:[User!]!,nextCursor:[String!],total:Int!}
  type PublicChannel {id:ID!,name:String!,description:String!,ownerId:ID!,ownerName:String!,subscriberCount:Int!,expiresAt:DateTime!}
  type ChannelSearchPage {items:[PublicChannel!]!,nextCursor:[String!]}
  type Query {
    searchUsers(name:String!,limit:Int! = 10,cursor:[String!]):PaginatedUserResponse!
    searchChannels(name:String!,limit:Int! = 50,cursor:[String!]):ChannelSearchPage!
  }
`);
schema.getType('DateTime').serialize = (value) => new Date(value).toISOString();
function searchParameters(name, limit, cursor) {
  ensure(
    typeof name === 'string' &&
      name.length <= 80 &&
      Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 50,
    400,
    'Invalid search',
  );
  ensure(
    cursor == null ||
      (Array.isArray(cursor) &&
        cursor.length === 2 &&
        cursor[0] === 'postgres'),
    400,
    'Invalid search cursor',
  );
  return [
    `%${name.trim().replace(/[\\%_]/g, '\\$&')}%`,
    cursor == null ? null : id(cursor[1]),
    limit + 1,
  ];
}
function mountSearch(app, db, auth) {
  const root = {
    async searchUsers({ name, limit, cursor }) {
      const params = searchParameters(name, limit, cursor);
      const rows = (
        await db.query(
          `SELECT u.id::text AS id,u.name FROM {{users}} u WHERE u."expiresAt">now() AND u.name ILIKE $1
        AND ($2::integer IS NULL OR u.id<$2) ORDER BY u.id DESC LIMIT $3`,
          params,
        )
      ).rows;
      const total = (
        await db.query(
          'SELECT count(*)::integer AS total FROM {{users}} WHERE "expiresAt">now() AND name ILIKE $1',
          [params[0]],
        )
      ).rows[0].total;
      return {
        data: rows.slice(0, limit),
        nextCursor:
          rows.length > limit ? ['postgres', rows[limit - 1].id] : null,
        total,
      };
    },
    async searchChannels({ name, limit, cursor }) {
      const rows = (
        await db.query(
          `SELECT c.id::text AS id,c.name,c.description,c."ownerId"::text AS "ownerId",u.name AS "ownerName",u."expiresAt",
        (SELECT count(*)::integer FROM {{channel_subscriptions}} s JOIN {{users}} member ON member.id=s."userId"
          WHERE s."channelId"=c.id AND member."expiresAt">now()) AS "subscriberCount"
        FROM {{channels}} c JOIN {{users}} u ON u.id=c."ownerId" WHERE u."expiresAt">now() AND c.name ILIKE $1
        AND ($2::integer IS NULL OR c.id<$2) ORDER BY c.id DESC LIMIT $3`,
          searchParameters(name, limit, cursor),
        )
      ).rows;
      return {
        items: rows.slice(0, limit),
        nextCursor:
          rows.length > limit ? ['postgres', rows[limit - 1].id] : null,
      };
    },
  };
  app.post('/graphql', auth.middleware, async (req, res) => {
    const { query, variables, operationName } = req.body || {};
    ensure(
      typeof query === 'string' && query.length <= 10000,
      400,
      'Invalid GraphQL query',
    );
    // Bound expanded complexity as well as text size; fragments are unnecessary
    // for these two small public-search queries and cannot bypass this bound.
    let fields = 0;
    try {
      visit(parse(query), {
        Field() {
          fields++;
        },
        FragmentSpread() {
          throw new Error();
        },
      });
    } catch {
      return res
        .status(400)
        .json({ errors: [{ message: 'Invalid GraphQL query' }] });
    }
    ensure(fields <= 100, 400, 'GraphQL query too large');
    const result = await graphql({
      schema,
      source: query,
      rootValue: root,
      variableValues: variables,
      operationName,
    });
    if (result.errors)
      result.errors = result.errors.map((error) => ({
        message: error.originalError?.status
          ? error.message
          : 'Search request failed',
      }));
    res.json(result);
  });
}
module.exports = { mountSearch, searchParameters };
