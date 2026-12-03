# Single messaging service

A standalone plain JavaScript backend combining REST, GraphQL search, Socket.IO,
Signal key-bundle delivery, and image storage. One Node.js process and PostgreSQL
are the entire runtime. There is no NestJS, TypeScript compilation, ORM, Redis,
Elasticsearch, MongoDB, Kong, or inter-service HTTP traffic.

The original four services and their configuration remain intact. This directory
is an independent npm package, not part of the parent npm workspaces. Run its
commands **from this directory**, not the parent `mess-server` directory.

## Run locally

Use Node.js 22.12 or newer. A private `.env` may already be configured on this
machine; do not overwrite it. On a fresh checkout:

```sh
npm ci
cp .env.example .env
```

On Windows, use `Copy-Item .env.example .env` for the copy step. Set `DATABASE_URL`
and a strong random `JWT_SECRET` in `.env`. Generate a secret with:

```sh
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Then run:

```sh
npm run db:migrate
npm start
```

Development watch mode is `npm run dev`. No build step is needed. The default
port is 3000; a hosting provider's `PORT` takes precedence through its environment.
`GET /health` checks database connectivity. Requests use `/users`, `/groups`,
`/channels`, `/files`, `/graphql`, and Socket.IO's `/socket.io/` path on the same
origin. Browser frontend hosting is separate.

## Deploy as a Node.js project

Docker is optional. For Render or a comparable Node.js host, use:

| Setting                                          | Value                             |
| ------------------------------------------------ | --------------------------------- |
| Root directory (when repo root is `mess-server`) | `single-service`                  |
| Runtime                                          | Node.js 22+                       |
| Build command                                    | `npm ci --omit=dev`               |
| Start command                                    | `npm run db:migrate && npm start` |
| Health check                                     | `/health`                         |
| Instance count                                   | **1**                             |

Set these **server-side** environment variables in the hosting dashboard:

- `DATABASE_URL`: the PostgreSQL connection URL; Neon pooled endpoints work.
- `DB_SSL=true`: verify the hosted database's TLS certificate.
- `DB_SCHEMA=mess_single`: the isolated schema for this service.
- `JWT_SECRET`: a stable random secret of at least 32 characters.
- `ISSUER_ID=mess-single`.
- `CORS_ORIGINS`: your frontend's HTTPS origin, or a comma-separated list.
- `NODE_ENV=production`.
- `TRUST_PROXY=true` when the host terminates HTTPS through exactly one trusted
  reverse proxy. Otherwise leave it false.

The included `render.yaml` describes one free Node web service with an external
database. Select `single-service/render.yaml` as the Blueprint path. It generates
a JWT secret and prompts for the database URL and browser origins; it does not
create any paid database. If your repository has a different root, adjust
`rootDir` accordingly. Hosting free-tier quotas and cold starts still apply.

Use the platform's HTTPS endpoint for clients. The service itself verifies tokens;
Kong is not required. It does not store uploads or database state on the host's
temporary filesystem. [Render Blueprint reference](https://render.com/docs/blueprint-spec)

## Connect the existing client

Point every client service URL at this single origin:

```dotenv
EXPO_PUBLIC_REST_API_URL=http://localhost:3000
EXPO_PUBLIC_GRAPHQL_API_URL=http://localhost:3000/graphql
EXPO_PUBLIC_WEBSOCKET_API_URL=http://localhost:3000
EXPO_PUBLIC_WEBSOCKET_PATH=/socket.io/
EXPO_PUBLIC_FILE_API_URL=http://localhost:3000
```

For a deployed service, replace `http://localhost:3000` with its HTTPS origin in
all four URLs, then restart/rebuild the client. Clear any developer port overrides
for the old individual services. Physical phones need your computer's LAN address
for local testing; Android emulator host substitution still works.

The HTTP response shapes, public-search GraphQL queries, and Socket.IO event names
match the current client. Delivery/file IDs remain 24-character hex strings for
client compatibility, although storage uses PostgreSQL sequences and random IDs.
Search cursors are now `["postgres", "last-id"]`; restart searches when switching
backends. Results sort by descending numeric ID rather than Elasticsearch update
time. Groups are private and are never included in public search.

Recipient deletion uses `DELETE_CHAT` with `{ chatId, messageId?, ticket? }`.
Omit `messageId` to clear a conversation; group requests require a fresh group
grant and channel requests require the owner's current `CHANNEL_SYNC` grant.
Either private-chat participant or any current group member can delete for
recipients. Only the channel owner can delete channel posts for everyone.
The server deletes matching messages and images in PostgreSQL and emits
`CHAT_DELETED` with `{ chatId, messageId?, cutoff }` to the affected rooms.
Notifications persist for one hour and replay on account reconnect or channel
room synchronization. The server cutoff preserves messages sent after a clear.
Apply migration `002-chat-deletions.sql` with `npm run db:migrate` before starting
the updated service.

This is a **new data store**, not an automatic migration of old PostgreSQL/MongoDB
data. Use a fresh client account with the new service. Existing tokens and Signal
sessions are tied to the previous accounts. The original services can continue
using their own data; they do not share this service's schema or search index.

## Authentication and permissions

Only account creation (`POST /users`), health checks, and browser CORS preflight
are public. All user/group/channel/file endpoints and GraphQL search require a
Bearer JWT. The service verifies HS256 signatures, issuer, mandatory expiry and
subject, then checks that the PostgreSQL account still exists and has not expired.

Socket.IO verifies the handshake token and repeats verification plus the active
account lookup on every supported event. Connections disconnect at token/account
expiry; the client reconnects using its renewed token. Removed accounts lose
access immediately. Channel rooms require a signed subscription snapshot and
are checked against current subscriptions. Channel publication also checks current
ownership. Group sends check the current membership version under a row lock;
previous grants cannot authorize new sends after membership changes.

Upload grants are signed for a specific account and audience. Private images can
be read only by their owner/recipient, and group images by the saved recipient
snapshot. Public channel images are readable by active accounts. The server
retains Signal ciphertext and encrypted private/group image bytes; encryption
keys remain on clients. It cannot decrypt or resize encrypted attachments.

Signal binary strings are base64-encoded only while stored in PostgreSQL JSONB
(which cannot contain NUL characters). They are decoded back to the exact original
ciphertext before live delivery or history replay. This encoding does not change
the client protocol or replace encryption.

Limits: one image per message, **1 MiB** original image (plus the 16-byte AES-GCM
tag for encrypted uploads), JPEG/PNG/WebP, public image dimensions up to 4096px,
20 group members, 4000-character channel posts. Avatars/logos are validated and
re-encoded to 256px JPEG. Anonymous account creation and socket events have bounded
in-memory rate limits. They reset on process restart.

## Storage, expiry and operations

`DB_SCHEMA` defaults to `mess_single`. Queries explicitly qualify that schema,
so both Neon transaction pooling and direct PostgreSQL connections work without
session-level `search_path` options. SQL values are parameterized; table/schema
identifiers come only from a validated configuration and a fixed table allowlist.
`{{users}}`-style placeholders in SQL are expanded by the database wrapper.

Versioned SQL migrations run in a transaction, with an advisory lock and stored
checksums. Running `db:migrate` again is safe. Do not edit applied migrations;
add a new numbered migration instead. No schema synchronization runs in application
code. Startup requires the migration table to exist. The deployment start command
applies pending migrations before listening. Back up your database before upgrades.

Accounts expire after 24 hours offline, with the existing 60-second connection-loss
allowance on authenticated heartbeats. Messages/images expire after one hour and
may expire earlier with their account/owner/attachment. Reads enforce expiry
immediately. Cleanup runs at startup and every minute in bounded batches; delayed
cleanup after host sleep cannot expose expired records. PostgreSQL foreign keys
cascade account/group/channel deletion to related records.

One-time Signal prekeys are consumed under row locks so concurrent requests cannot
receive the same prekey. Append operations enforce increasing IDs and preserve
identity pinning. Message IDs deduplicate retries; recipient acknowledgments delete
direct-message deliveries. Private-group history returns only the requesting
recipient's encrypted copy from each saved snapshot.

The database connection pool defaults to five connections. Public search uses
literal case-insensitive substring queries, suitable for small datasets; consider
reviewed trigram indexes if traffic grows. PostgreSQL stores attachment bytes, so
watch database and bandwidth quotas even with the 1 MiB limit. PostgreSQL can reuse
space after cleanup; deletes do not necessarily shrink its physical files at once.

Keep **one running instance**: live Socket.IO fan-out and connection rate limits
are in process. Horizontal scaling needs a shared event adapter. There is no
always-running cleanup worker while the host sleeps. Graceful shutdown closes
sockets, HTTP connections, timers, and the database pool.

## Tests

```sh
npm run check
npm test
```

Without `TEST_DATABASE_URL`, unit tests run and integration tests are explicitly
skipped. To include real HTTP, GraphQL, Socket.IO, file and SQL integration tests,
set `TEST_DATABASE_URL` to a test database URL before `npm test`. Tests create a
random isolated `test_mess_*` schema and drop only that schema in cleanup. They
cover token rejection, account expiry, concurrent prekeys, identity pinning,
message deduplication/ACKs, private membership/history, channel ownership/fan-out,
image size/access/scope/expiry, search, restart persistence and cascading cleanup.

## Optional Docker

The Dockerfile packages this directory only. It runs migrations, then starts the
same Node process as the native deployment. For a local application-plus-PostgreSQL
stack, set `JWT_SECRET`, a URL-safe hex `DB_PASSWORD`, and browser origins in `.env`,
then run:

```sh
docker compose up --build -d
```

This uses a separate database volume and publishes only application port 3000.
It does not use the Neon connection from `.env`; Compose overrides it with the
local database container. Put HTTPS in front for public VM hosting. Do not use
`docker compose down -v` if you want to preserve its database.
