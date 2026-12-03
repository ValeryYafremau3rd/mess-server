# Message retention and exchange

Messages expire one hour after creation. MongoDB's `messages.createdAt` TTL index
uses `expireAfterSeconds: 3600`. Pending-message queries also exclude expired
records, because MongoDB deletes expired documents in a background pass rather
than at an exact instant. Existing timestamped records are covered by the index.
Public key bundles are not messages and do not expire with this index.

Image attachments use the separate [file service](file-service/README.md). Each
image has a new AES-GCM key carried inside its Signal-encrypted message, with
participant-only downloads and a one-hour `expiresAt` TTL. The server stores only
image ciphertext. Account cleanup also deletes image attachments.

The server verifies the WebSocket JWT signature, algorithm, issuer and expiry,
and derives the sender and key-upload owner from that token. The client sends
only Signal ciphertext and routing metadata. Every accepted message is queued
before live delivery; connecting does not delete pending messages. The receiver
acknowledges each MongoDB delivery ID only after decryption, metadata validation,
and local persistence. Only the addressed recipient can acknowledge it. Queued
retries with the same sender/message ID return the original record. Successful
receipts delete server copies immediately; unacknowledged copies expire after
one hour. This is delivery queuing, not server-side chat-history storage.

The client prunes local history on hydration, message insertion, once a minute,
and when returning to the foreground. Expiry removes conversations that have no
remaining messages unless they are saved contacts. Unknown incoming senders
appear in the Contacts list as conversations, with previews; they are not
automatically added to the account's saved contacts.

Prekeys are consumed atomically, use increasing IDs, and are replenished through
`UPLOAD_PREKEYS` / `REQUEST_PREKEYS`. Empty one-time-prekey pools can fall back to
the signed prekey. Existing private prekeys are retained for queued messages.
Keys and sessions are scoped by local account. Legacy unscoped keys remain
available to the first existing account that claims them. Known contact identity
keys are stored as base64 and changes are rejected, including a receiving-side
check that works around a missing `await` in the installed Signal library.

The unused GraphQL plaintext `getChatHistory` query is no longer exposed. History
is decrypted and retained on the client only; messages are not indexed in
Elasticsearch.

## Validation

From `mess-client`: `npm run test:messages` exercises actual Signal encryption,
replies, ciphertext tampering, exhausted prekeys, identity changes, retention, incoming conversations,
receipt ordering, duplicate delivery and partial pending-batch failures.

From `mess-server`:

```sh
npm test --workspace=websocket-service -- --runInBand auth.service.spec.ts message.service.spec.ts presence.store.spec.ts
npm run build
```

Live local checks additionally verified the actual TTL index, forged JWT
rejection, authenticated sender binding, idempotent queued retries, receipt
ownership, reconnect redelivery, and concurrent one-time-prekey consumption.

The server builds and client web export pass. The client's full strict TypeScript
check still reports existing implicit-any annotations, search-pagination typing,
and crypto-polyfill typing errors outside the encryption-flow fixes.

## Remaining security limits

This is a focused bug review, not an independent cryptographic audit.

- Decrypted history, tokens and private keys still use AsyncStorage. Device
  encryption / hardware-backed key storage and an encrypted local database are
  not implemented here.
- Identity pinning is trust on first use. A safety-number comparison and an
  explicit, verified key-reset flow are still needed. Changed keys currently
  block exchange rather than being silently accepted.
- Session updates and plaintext history are separate storage operations. A
  process or device failure between them can still lose a message even with
  delivery acknowledgements. Transactional local storage is needed for a full
  crash-consistency guarantee.
- There is one Signal device per account. Multi-device delivery and recovery
  need a device-aware protocol; opening independent devices is not supported.
- A send timeout can be ambiguous after server acceptance; there is no durable
  outgoing retry queue yet. The UI keeps the draft and displays the failure.
- Accounts expire after 24 hours. REST checks the account row on every authorized
  request; WebSocket authentication verifies signed account tokens locally. Deletion
  immediately prevents further REST requests; signed WebSocket tokens remain valid
  until expiry. Expired sockets have
  a disconnect timer. Cleanup of database records runs at startup and once per
  minute; client account data is cleared on expiry.
- Local development uses HTTP/WebSocket and a development JWT secret. Production
  requires authenticated TLS endpoints and production secrets.

References: [MongoDB TTL indexes](https://www.mongodb.com/docs/manual/core/index-ttl/)
and [Signal X3DH identity authentication](https://signal.org/docs/specifications/x3dh/).
