# Public channels

REST owns channel creation/deletion and subscriptions in PostgreSQL. It writes
public channel records directly to Elasticsearch on creation, deletion and
subscription changes. There is no channel_events table or event polling.

Channels remain until explicitly deleted by the owner or until the owner account is deleted.
Accounts expire after one day offline. Account deletion removes owned channels,
subscriptions and Elasticsearch records. GraphQL searches channel records without
a cached expiry filter; REST remains authoritative for channel availability.
Room and posting tickets remain short-lived and capped at account inactivity expiry.

GraphQL searches Elasticsearch only. It never connects to PostgreSQL or MongoDB.
The client combines public search results with subscriptions fetched from REST.

WebSocket stores, sends and retrieves messages in MongoDB only. It does not read
account/channel/subscription tables and does not call REST or GraphQL.

## Connection and permissions

The client fetches GET /channels/subscriptions from REST when the socket connects.
REST returns ids and an account-bound, signed five-minute ticket containing room
memberships and owner posting permissions. The client sends these to CHANNEL_SYNC.
WebSocket verifies the signature locally and joins channel:<id> rooms. Private
messages use user:<id> rooms on the same connection. Tickets refresh every four
minutes, after subscription changes and before publishing.

Only a signed owner permission allows CHANNEL_PUBLISH. The body is
{ channelId, id: UUID, message, attachmentId? }; acknowledgement is { success, post } or
{ success: false, error }. Subscribers receive CHANNEL_POST.

CHANNEL_HISTORY accepts { channelId, cursor? } and returns
{ success, items, nextCursor }. History is public to authenticated accounts.
Messages are plaintext public broadcasts, limited to 4000 characters, retained
for one hour and capped by the owner's account expiry. MongoDB TTL deletes them;
history and client cache immediately filter expired records.

Owners can attach one public JPEG/PNG/WebP image (up to 1 MiB and 4096 by 4096
pixels), with or without a caption. The file service verifies the signed owner
grant, checks image bytes and stores them in MongoDB. WebSocket verifies the
attachment belongs to this owner, channel and message before publishing its
public metadata. Any active account can download channel images. Images expire
one hour after upload; posts are capped by the image deadline when attached.

## REST and search

- POST /channels: create a channel; owner is automatically subscribed.
- PATCH /channels/:id: owner edits the name, description and logo.
- GET /channels/mine: list subscribed channels.
- GET /channels/subscriptions: signed room/posting permissions.
- GET /channels/:id: public metadata with viewer subscription flags.
- POST /channels/:id/subscribe and DELETE /channels/:id/subscribe.
- DELETE /channels/:id: owner-only deletion of state and search record.

Create/edit accept JSON fields or multipart `name`, `description`, `image` and
`removeLogo`. Logos use account-photo validation and become 256 by 256 JPEGs in
PostgreSQL. The shared create/edit modal exposes logo selection/removal and owner
editing. Channel name/description changes update Elasticsearch; search-result
logos are fetched separately from REST so GraphQL remains Elasticsearch-only.

GraphQL searchChannels(name, limit, cursor: [String!]) reads public documents in
the channels index, with expiry filtering and cursor pagination like user search.

## Consistency limits

Without inter-service calls or a shared state queue, WebSocket cannot immediately
observe channel/account deletion or changes made on another device. Previously
issued permissions remain valid for at most five minutes. Message records expire
naturally within one hour; REST does not delete MongoDB records. Other clients
refresh REST metadata when opening the channel; no channel-state events are sent
by WebSocket. Elasticsearch updates are direct and have no background retry queue.

## UI

Channels uses the contacts list/search components, a create button, subscribe
actions and owner-only deletion. Posting and history use WebSocket. Groups have
a separate private membership flow. Channel messages are excluded from persisted
client query storage.
