# Private groups

Any active account can create multiple groups. Any member can add another active
account using the user-name search modal, without changing contacts. Adding is
immediate; there is no acceptance step, public discovery or subscribe endpoint.
Only the owner can delete a group. The first version supports 20 active members,
messages up to 4000 characters with one optional image, and one-hour retention.

Groups remain until explicitly deleted by the owner or until the owner account is deleted.
Accounts expire after one day offline; active clients renew their inactivity deadline
through REST. Account deletion cascades owned groups and memberships. Messaging
grants remain short-lived and are capped at the owner account inactivity deadline.

## Services

REST stores groups, membership versions and members in PostgreSQL. Account/owner
deletion cascades through this state. User discovery reuses GraphQL user search
in Elasticsearch. Private group membership is not publicly indexed. WebSocket
stores and delivers encrypted messages using MongoDB only. Services do not call
one another.

REST endpoints require an active account:

- `GET /groups`: groups the caller belongs to.
- `POST /groups` with `{ name, description? }`.
- `PATCH /groups/:id`: owner updates the name, description or logo.
- `GET /groups/:id`: metadata and active members; members only.
- `POST /groups/:id/members/:userId`: any member adds another account.
- `GET /groups/:id/grant`: signed messaging permissions for the current roster.
- `DELETE /groups/:id`: owner-only deletion.
- `DELETE /groups/:id/members/me`: leave (the owner must delete instead).
- `DELETE /groups/:id/members/:userId`: owner removes a member.

Create/edit also accept multipart fields `name`, `description`, optional `image`
and `removeLogo`. Logos reuse account-photo validation: JPEG/PNG/WebP up to 1 MiB,
normalized to a metadata-free 256 by 256 JPEG and stored in PostgreSQL. The shared
create/edit modal manages profiles; the owner edit modal lists all members with
remove actions. The add-person modal reuses contacts when its search is empty and
the existing GraphQL user search when a name is entered.

Duplicate additions are idempotent. A group-row lock serializes additions and
enforces the limit; adding a member increments the version.
Leaving or removing an existing member also increments the version. Fresh
messaging grants omit that member, and new sends encrypt only for the updated
roster. Previously delivered messages/keys cannot be recalled.

## Messages

Before sending, the client fetches a fresh signed grant and encrypts separately
for every other member using the existing pairwise Signal sessions. Encrypted
metadata includes message ID, sender, recipient, group ID and membership version.
Recipients verify that context. Private and group decryption use one receive
queue because they share Signal sessions.

`GROUP_SEND` accepts `{ groupId, id, version, ticket, copies: [{ to, payload }], attachmentId? }`.
WebSocket verifies the signature locally and requires one encrypted copy per
authorized recipient. It stores one atomic batch in MongoDB `group_messages` and
emits only each recipient's copy in `GROUP_MESSAGE` to their `user:<id>` room.
Acknowledgements return `{ success, createdAt, expiresAt }`.

`GROUP_HISTORY` accepts `{ groupId, ticket, cursor? }` and returns
`{ success, items, nextCursor }`. Queries filter by recipient, group and expiry.
Clients replay oldest first, deduplicate, and refresh on opening and every 15
seconds. A newly added member has no encrypted copy of older messages and cannot
retrieve them. The sender stores their own message locally, as with private chats.
Group conversations are excluded from the contacts list.

Messages expire after one hour, capped by the owner's account expiry. MongoDB
TTL deletes stored ciphertext, history filters expiry immediately, and client
storage/views prune expired messages. Retries preserve original timestamps.

Images are encrypted once with a fresh AES-256-GCM key. The key and nonce are
included inside each recipient's Signal message. Image authentication binds the
message ID, sender and `group:<id>` context. The file service verifies the signed
grant locally and saves the recipient snapshot, so later members cannot download
earlier images. WebSocket checks attachment ownership, group, version and message
ID in MongoDB. Image-only messages and captions are supported; JPEG/PNG/WebP are
limited to 1 MiB and 4096 by 4096 pixels. Image/message expiry is capped by the
earliest applicable deadline, and each file is stored only once.

## Limits

Missing recipient encryption keys cause a send failure; plaintext and partial recipient lists are
never used as fallback. Existing identity-verification, single-device, local
plaintext-storage and outgoing-retry limitations still apply.

Signed permissions last at most five minutes. Without inter-service calls,
previously issued grants can remain valid after leaving, removal or group/account deletion until
expiry. Clients fetch fresh grants before sending. Deletion removes PostgreSQL
state; stored MongoDB ciphertext expires independently.
