# Image attachments

Port 3004 locally; Kong proxies /files. Root server npm install/start/dev/build
includes this workspace. There is one image per message, with an optional caption.
JPEG, PNG and WebP are supported, up to 1 MiB and 4096 by 4096 pixels.

## Encryption and access

Private chat images use a fresh AES-256-GCM key and nonce. The key is carried in
the Signal-encrypted message; only the sender and recipient can download the file.

Group images are encrypted once. The key is included inside every recipient's
Signal-encrypted copy. Additional authenticated data binds the message ID, sender
and group:<id>. The file stores a fixed recipient snapshot from the signed REST
grant; people added later cannot download an earlier image.

Channel images are public to active accounts and stored without encryption,
matching public channel text. Only a signed channel-owner permission allows
uploading. The service checks public image signatures, type and dimensions;
encrypted-image checks run before encryption and after decryption on clients.

The file service verifies account JWTs and active PostgreSQL accounts. Group and
channel upload permissions are verified locally from REST-signed grants; no
application service calls another. WebSocket checks attachment scope, owner,
message ID, expiry and group version directly in MongoDB before accepting it.

## Storage and lifetime

MongoDB attachments stores binary ciphertext for private/group images, and binary
public image data for channels. Keys and nonces are never stored in file records.
A unique (ownerId, messageId) index enforces one image per message across targets.

Files expire one hour after upload, capped by the sender account and recipient
account or group/channel owner deadline. MongoDB TTL removes expired records;
all reads enforce expiry immediately. Message expiry is capped by image expiry.
Downloads use application/octet-stream, no-store and nosniff. The client renders
validated bytes as an in-memory data URI and clears the display on expiry.

## API

Every /files endpoint requires Authorization: Bearer <account token>.
POST /files accepts application/octet-stream and messageId/mediaType plus exactly
one of recipientId, groupId or channelId as query parameters. Private/group
uploads contain ciphertext (maximum 1 MiB plus the 16-byte AES-GCM tag); channel
uploads contain the public image bytes. Responses contain ID, message ID, type,
byte count and expiry, without a key.

Group/channel uploads additionally require X-Upload-Grant with the ticket from
GET /groups/:id/grant or GET /channels/subscriptions. Tickets never go in URLs.
Kong CORS allows this header.

GET /files/:id downloads the authorized image. GET /files/:id/metadata returns
routing metadata under the same access rules. DELETE /files/:id removes an
owner's abandoned upload. GET /health is unauthenticated.

Uploads that fail before message emission are removed. A timed-out send may have
already delivered, so its file remains until expiry. Missing or expired images
show a placeholder. Local attachment keys still use AsyncStorage, as documented
in ../MESSAGE-FLOW.md; expiry cannot prevent recipients saving copies.

## Configuration and checks

Configure MONGODB_URI, MONGODB_FAMILY, JWT_SECRET, ISSUER_ID, DB_HOST, DB_USERNAME,
DB_PASSWORD and optionally DB_PORT/DB_NAME/FILE_PORT. The root .env loads locally.
Client EXPO_PUBLIC_FILE_API_URL points to localhost:3004 or the Kong gateway origin.
The existing Dockerfile installs the image-size dependency for public validation.
Use HTTPS/WSS and production secrets outside local development.

npm test --workspace=file-service checks access, scoped grants, public image
validation, limits, one-per-message and expiry. Client npm run test:messages
checks real Signal/AES encryption, group image round trips and channel upload
behavior. Live checks cover delivery/history, access snapshots, cross-scope
attachment rejection and MongoDB storage. Docker/Kong runtime was not executed.
