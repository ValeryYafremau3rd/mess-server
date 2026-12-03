export type AccountClaims = { sub: string | number; exp: number; iss: string };
export type AuthenticatedUser = Omit<AccountClaims, 'sub'> & {
  sub: string;
  accountExpiresAt: string;
};
export type EncryptedPayload = {
  type: number;
  body: string;
  registrationId: number;
};
export type GroupCopy = { to: string; payload: EncryptedPayload };
export type GroupGrant = {
  sub: string;
  groupId: string;
  version: number;
  members: { id: string; name?: string }[];
  groupExpiresAt: string;
  exp: number;
};
export type GroupSend = {
  ticket: string;
  groupId: string;
  version: number;
  id: string;
  copies: GroupCopy[];
  attachmentId?: string;
};
export type Publisher = { id: string; name: string; expiresAt: string };
export type ChannelGrant = {
  sub: string;
  rooms: string[];
  publishers?: Publisher[];
  exp: number;
};
export type AttachmentRecord = {
  ownerId: string;
  recipientIds?: string[];
  groupId?: string;
  channelId?: string;
  version?: number;
  messageId: string;
  public?: boolean;
  expiresAt: Date;
  mediaType: string;
  bytes: number;
};
export type SessionData = {
  user: AuthenticatedUser;
  expiryTimer?: ReturnType<typeof setTimeout>;
  channelGrantTimer?: ReturnType<typeof setTimeout>;
  channelPublishers?: Publisher[];
  channelGrantExpiresAt?: number;
};
export type ChannelClient = {
  data: { user: { sub: string } } & Omit<Partial<SessionData>, 'user'>;
  rooms: Set<string>;
  join: (room: string) => void | Promise<void>;
  leave: (room: string) => void | Promise<void>;
  emit: (event: string) => unknown;
};

export type MessagingSocket = import('socket.io').Socket<
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  SessionData
>;
