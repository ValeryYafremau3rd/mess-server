-- Durable deletion notifications outlive the messages they remove.
CREATE TABLE {{chat_deletions}} (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room text NOT NULL,
  document jsonb NOT NULL,
  "expiresAt" timestamptz NOT NULL
);
CREATE INDEX chat_deletions_room ON {{chat_deletions}} (room, sequence);
CREATE INDEX chat_deletions_expiry ON {{chat_deletions}} ("expiresAt");
