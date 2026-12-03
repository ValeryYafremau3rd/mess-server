# Local development

For a single-VM Oracle Cloud deployment, see
[deploy/oracle/README.md](deploy/oracle/README.md). It uses a separate production
Compose stack with HTTPS and generated credentials.

See [MESSAGE-FLOW.md](MESSAGE-FLOW.md) for one-hour retention, encrypted delivery,
regression tests, and the remaining security limitations.
See [file-service/README.md](file-service/README.md) for encrypted image attachments.
See [CHANNELS.md](CHANNELS.md) for public broadcasts, search and subscriptions.
See [GROUPS.md](GROUPS.md) for private groups, member invitations and encryption.

Account photos are stored in PostgreSQL's user record as JPEG data URLs. Upload
with authenticated `POST /users/avatar` (multipart field `image`, maximum 5 MB),
fetch with `GET /users/:userId/avatar`, and remove with `DELETE /users/avatar`.
The server accepts JPEG/PNG/WebP content, strips metadata and creates a 256×256
thumbnail. The existing local TypeORM synchronization adds the nullable column.

Accounts expire after 24 hours offline. While the app is active, the client sends
an authenticated REST heartbeat every 30 seconds. PostgreSQL stores the renewed
inactivity deadline, including a 60-second connection-loss allowance. No online
indicator or Redis is required for account retention. Tokens renew before expiry.
REST cleanup runs at startup and every minute. It locks and rechecks expired
accounts before deleting them, so a concurrent heartbeat cannot revive deleted data.
Groups and channels have no separate lifetime. They remain until explicitly deleted
by their owner or until the owner's account is deleted. Account deletion cascades
PostgreSQL groups, channels and membership records; REST removes search documents.
GraphQL channel search does not filter by a stale cached owner deadline.
Messages and images still expire after one hour independently.

WebSocket verifies JWTs locally; the file service also checks PostgreSQL accounts.
Application services do not call one another. GraphQL
search reads Elasticsearch only. The client clears local account data on expiry.

Use Node.js 22.12 or newer. From this directory:

```sh
npm install
npm run dev
```

The root package uses npm workspaces, so `npm install` installs dependencies for
all four service folders. `npm run dev` runs all four services with file watching;
`npm start` runs them without watching. Stop them together with Ctrl+C.
`npm run build` builds all services.

The root `.env` supplies configuration to every service started through these
commands. A local `.env` is provided; on a fresh checkout, copy `.env.example` to
`.env`. Edit its credentials to match your local installation. The JWT secret is
for local development only. Avoid setting a shared `PORT`, since services use
different default ports.

Start these dependencies locally before starting the Node services (no Docker
is required by the npm commands):

- MongoDB at `mongodb://localhost:27017`, using the `mess-db` database.
- Redis is skipped when `NODE_ENV=development`, unless `REDIS_ENABLED=true`.
  Socket.IO uses its default adapter and presence is stored in memory with
  heartbeat expiry. Run one WebSocket process in this mode. Production still
  requires Redis at `REDIS_URL`.
- PostgreSQL at `localhost:5432`, with database `mess-db` and a login matching
  `DB_USERNAME` / `DB_PASSWORD`. Create the database first; REST creates its tables
  using its existing TypeORM synchronization setting.
- Elasticsearch at `https://localhost:9200`, authenticated with
  `ELASTICSEARCH_USERNAME` and `ELASTICSEARCH_PASSWORD`. For a local self-signed
  certificate, `ELASTICSEARCH_TLS_REJECT_UNAUTHORIZED=false` is honored only in
  development. Production always verifies certificates.

`MONGODB_FAMILY=4` selects IPv4 for local MongoDB installations that bind only to
`127.0.0.1`, while keeping the connection URL as `mongodb://localhost:27017/mess-db`.

Service endpoints:

| Service         | Local URL                     |
| --------------- | ----------------------------- |
| REST API        | http://localhost:3000         |
| GraphQL         | http://localhost:3003/graphql |
| Socket.IO       | http://localhost:3002         |
| Encrypted files | http://localhost:3004/files   |

These commands run the application services directly. Kong is not started; its
gateway routing and JWT enforcement do not apply to these direct endpoints.
Configure local clients to use the corresponding service URLs.

The sibling `mess-client/.env` uses these direct URLs and Socket.IO path
`/socket.io/`. Restart Expo with `npm run web` after changing its environment.
These localhost URLs work for a browser or Electron on this computer. For a
physical phone, replace localhost in the client URLs with this computer's LAN IP;
for the Android emulator use `10.0.2.2`. The gateway path
`/websocket/socket.io/` can still be selected with
`EXPO_PUBLIC_WEBSOCKET_PATH` when running behind Kong.
