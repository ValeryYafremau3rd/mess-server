import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { WsException } from '@nestjs/websockets';
import { Server } from 'socket.io';
import { mongo } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import type {
  AttachmentRecord,
  ChannelClient,
  ChannelGrant,
} from '../messages/realtime.types';
type ChannelInput = {
  channelId: string;
  id: string;
  message: string;
  attachmentId?: string;
  image?: unknown;
  images?: unknown;
};
type PublicImage = {
  version: number;
  public: boolean;
  id: string;
  messageId: string;
  mediaType: string;
  bytes: number;
  expiresAt: string;
};
interface ChannelPost {
  channelId: string;
  id: string;
  from: string;
  to: string;
  message: string;
  image?: PublicImage;
  sender: { id: string; name: string };
  createdAt: Date;
  expiresAt: Date;
}

export const CHANNEL_POST_TTL_MS = 60 * 60 * 1000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;

@Injectable()
export class ChannelsRealtimeService implements OnModuleInit {
  private server?: Server;
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}
  private get posts() {
    return this.connection.db!.collection<ChannelPost>('channel_posts');
  }
  attach(server: Server) {
    this.server = server;
  }

  async onModuleInit() {
    await this.posts.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.posts.createIndex({ channelId: 1, id: 1 }, { unique: true });
    await this.posts.createIndex({ channelId: 1, _id: -1 });
  }
  async sync(
    client: ChannelClient,
    snapshot: { ticket: string; ids: string[] },
  ) {
    let claims: ChannelGrant;
    try {
      claims = await this.jwt.verifyAsync<ChannelGrant>(snapshot?.ticket, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
        algorithms: ['HS256'],
        issuer: this.config.getOrThrow<string>('ISSUER_ID') + '/channel-rooms',
        audience: 'channel-rooms',
      });
    } catch {
      throw new WsException('Refresh your channel subscriptions');
    }
    if (
      claims.sub !== String(client.data.user.sub) ||
      !Array.isArray(claims.rooms) ||
      !Array.isArray(snapshot.ids) ||
      claims.rooms.length !== snapshot.ids.length ||
      snapshot.ids.some(
        (id) =>
          typeof id !== 'string' ||
          !/^\d+$/.test(id) ||
          !claims.rooms.includes(id),
      )
    ) {
      throw new WsException('Invalid channel subscription list');
    }
    client.data.channelPublishers = claims.publishers || [];
    client.data.channelGrantExpiresAt = claims.exp * 1000;
    const desired = new Set<string>(
      claims.rooms.map((id: string) => `channel:${id}`),
    );
    for (const room of client.rooms)
      if (room.startsWith('channel:') && !desired.has(room))
        await client.leave(room);
    for (const room of desired) await client.join(room);
    if (client.data.channelGrantTimer)
      clearTimeout(client.data.channelGrantTimer);
    client.data.channelGrantTimer = setTimeout(
      () => {
        for (const room of client.rooms)
          if (room.startsWith('channel:')) void client.leave(room);
        client.emit('CHANNEL_SYNC_REQUIRED');
      },
      Math.max(0, claims.exp * 1000 - Date.now()),
    );
    return { success: true };
  }
  async publish(client: ChannelClient, body: ChannelInput) {
    const channelId = String(body?.channelId || '');
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';
    if (
      !/^\d+$/.test(channelId) ||
      !UUID.test(body?.id || '') ||
      (!message && !body.attachmentId) ||
      message.length > 4000 ||
      body.image ||
      body.images
    ) {
      throw new WsException('Send up to 4000 characters or one image');
    }
    const userId = String(client.data.user.sub);
    const channel =
      (client.data.channelGrantExpiresAt || 0) > Date.now()
        ? client.data.channelPublishers?.find((entry) => entry.id === channelId)
        : null;
    if (!channel)
      throw new WsException('Only the active channel owner can broadcast');
    const createdAt = new Date();
    const image = await this.readImage(userId, channelId, body, createdAt);
    const post = await this.posts.findOneAndUpdate(
      { channelId, id: body.id },
      {
        $setOnInsert: {
          channelId,
          id: body.id,
          from: userId,
          to: channelId,
          message,
          ...(image ? { image } : {}),
          sender: { id: userId, name: channel.name },
          createdAt,
          expiresAt: new Date(
            Math.min(
              createdAt.getTime() + CHANNEL_POST_TTL_MS,
              new Date(channel.expiresAt).getTime(),
              image ? Date.parse(image.expiresAt) : Infinity,
            ),
          ),
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (
      !post ||
      post.from !== userId ||
      post.message !== message ||
      post.image?.id !== image?.id
    )
      throw new WsException('Message id already used');
    if (post.expiresAt <= createdAt) throw new WsException('Post expired');
    const result = {
      ...post,
      _id: String(post._id),
      createdAt: post.createdAt.toISOString(),
      expiresAt: post.expiresAt.toISOString(),
    };
    this.server?.to(`channel:${channelId}`).emit('CHANNEL_POST', result);
    return result;
  }
  private async readImage(
    userId: string,
    channelId: string,
    body: ChannelInput,
    createdAt: Date,
  ) {
    let image: PublicImage | undefined;
    if (body.attachmentId !== undefined) {
      if (
        typeof body.attachmentId !== 'string' ||
        !/^[a-f\d]{24}$/i.test(body.attachmentId)
      )
        throw new WsException('One public image is required');
      const file = await this.connection
        .db!.collection<AttachmentRecord>('attachments')
        .findOne({
          _id: new mongo.ObjectId(body.attachmentId),
          ownerId: userId,
          channelId,
          public: true,
          messageId: body.id,
          expiresAt: { $gt: createdAt },
        });
      if (!file)
        throw new WsException(
          'Channel image unavailable or not owned by this message',
        );
      image = {
        version: 1,
        public: true,
        id: String(file._id),
        messageId: file.messageId,
        mediaType: file.mediaType,
        bytes: file.bytes,
        expiresAt: file.expiresAt.toISOString(),
      };
    }
    return image;
  }
  async history(body: { channelId: string; cursor?: string }) {
    const channelId = String(body?.channelId || '');
    const cursor = body?.cursor;
    if (
      !/^\d+$/.test(channelId) ||
      (cursor && (typeof cursor !== 'string' || !/^[a-f\d]{24}$/i.test(cursor)))
    ) {
      throw new WsException('Invalid channel history request');
    }
    const rows = await this.posts
      .find({
        channelId,
        expiresAt: { $gt: new Date() },
        ...(cursor ? { _id: { $lt: new mongo.ObjectId(cursor) } } : {}),
      })
      .sort({ _id: -1 })
      .limit(51)
      .toArray();
    return {
      items: rows.slice(0, 50).map((post) => ({
        ...post,
        _id: String(post._id),
        createdAt: post.createdAt.toISOString(),
        expiresAt: post.expiresAt.toISOString(),
      })),
      nextCursor: rows.length > 50 ? String(rows[49]._id) : null,
    };
  }
}
