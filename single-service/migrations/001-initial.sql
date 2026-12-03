-- Isolated schema: the original services' tables and databases are untouched.
CREATE TABLE {{users}} (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(80) NOT NULL,
  avatar text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "expiresAt" timestamptz NOT NULL DEFAULT (now() + interval '1 day')
);
CREATE INDEX users_expiry ON {{users}} ("expiresAt");
CREATE TABLE {{user_contacts}} (
  "userId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  "contactId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  PRIMARY KEY ("userId", "contactId")
);
CREATE TABLE {{groups}} (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(80) NOT NULL,
  description varchar(280) NOT NULL DEFAULT '',
  logo text,
  "ownerId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE {{group_members}} (
  "groupId" integer NOT NULL REFERENCES {{groups}} ON DELETE CASCADE,
  "userId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  PRIMARY KEY ("groupId", "userId")
);
CREATE INDEX group_members_user ON {{group_members}} ("userId");
CREATE TABLE {{channels}} (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(80) NOT NULL,
  description varchar(280) NOT NULL DEFAULT '',
  logo text,
  "ownerId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE {{channel_subscriptions}} (
  "channelId" integer NOT NULL REFERENCES {{channels}} ON DELETE CASCADE,
  "userId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  PRIMARY KEY ("channelId", "userId")
);
CREATE INDEX subscriptions_user ON {{channel_subscriptions}} ("userId");
CREATE TABLE {{key_bundles}} (
  "userId" integer PRIMARY KEY REFERENCES {{users}} ON DELETE CASCADE,
  bundle jsonb NOT NULL
);
CREATE TABLE {{attachments}} (
  id varchar(24) PRIMARY KEY,
  "ownerId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  "recipientId" integer REFERENCES {{users}} ON DELETE CASCADE,
  "groupId" integer REFERENCES {{groups}} ON DELETE CASCADE,
  "channelId" integer REFERENCES {{channels}} ON DELETE CASCADE,
  "messageId" uuid NOT NULL,
  metadata jsonb NOT NULL,
  data bytea NOT NULL CHECK (octet_length(data) <= 1048592),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "expiresAt" timestamptz NOT NULL,
  UNIQUE ("ownerId", "messageId"),
  CHECK (num_nonnulls("recipientId", "groupId", "channelId") = 1)
);
CREATE INDEX attachments_expiry ON {{attachments}} ("expiresAt");
CREATE TABLE {{messages}} (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('direct','group','channel')),
  scope text NOT NULL,
  "messageId" varchar(100) NOT NULL,
  "senderId" integer NOT NULL REFERENCES {{users}} ON DELETE CASCADE,
  "recipientId" integer REFERENCES {{users}} ON DELETE CASCADE,
  "groupId" integer REFERENCES {{groups}} ON DELETE CASCADE,
  "channelId" integer REFERENCES {{channels}} ON DELETE CASCADE,
  document jsonb NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "expiresAt" timestamptz NOT NULL,
  UNIQUE (kind, scope, "messageId")
);
CREATE INDEX messages_expiry ON {{messages}} ("expiresAt");
CREATE INDEX direct_inbox ON {{messages}} ("recipientId", sequence) WHERE kind='direct';
CREATE INDEX messages_history ON {{messages}} (kind, scope, sequence);
