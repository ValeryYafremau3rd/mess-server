import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { WsException } from '@nestjs/websockets';
import { Server } from 'socket.io';
import type {
  AttachmentRecord,
  GroupCopy,
  GroupGrant,
  GroupSend,
} from '../messages/realtime.types';
interface GroupMessage {
  groupId: string;
  id: string;
  from: string;
  version: number;
  attachmentId?: string;
  copies: GroupCopy[];
  createdAt: Date;
  expiresAt: Date;
}

@Injectable()
export class GroupsMessageService implements OnModuleInit {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}
  private get messages() {
    return this.connection.db!.collection<GroupMessage>('group_messages');
  }
  async onModuleInit() {
    await this.messages.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0 },
    );
    await this.messages.createIndex({ groupId: 1, id: 1 }, { unique: true });
    await this.messages.createIndex({ 'copies.to': 1, groupId: 1, _id: -1 });
  }
  private async verify(
    userId: string,
    body: Pick<GroupSend, 'ticket' | 'groupId'>,
  ) {
    try {
      const claims = await this.jwt.verifyAsync<GroupGrant>(body?.ticket, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
        algorithms: ['HS256'],
        issuer: this.config.getOrThrow<string>('ISSUER_ID') + '/group-messages',
        audience: 'group-messages',
      });
      if (
        claims.sub !== userId ||
        claims.groupId !== body.groupId ||
        !Array.isArray(claims.members) ||
        !claims.members.some((member) => member.id === userId)
      )
        throw new Error();
      return claims;
    } catch {
      throw new WsException('Refresh group membership');
    }
  }
  private envelope(
    message: GroupMessage & { _id: mongo.ObjectId },
    to: string,
  ) {
    return {
      _id: String(message._id),
      id: message.id,
      groupId: message.groupId,
      version: message.version,
      from: message.from,
      to,
      payload: message.copies.find((copy) => copy.to === to)!.payload,
      type: message.attachmentId ? 'IMAGE' : 'TEXT',
      attachmentId: message.attachmentId,
      createdAt: message.createdAt.toISOString(),
      expiresAt: message.expiresAt.toISOString(),
    };
  }
  async publish(userId: string, body: GroupSend, server: Server) {
    const grant = await this.verify(userId, body);
    this.validateCopies(userId, body, grant);
    const createdAt = new Date();
    const imageExpiry = await this.imageExpiry(userId, body, grant, createdAt);
    const expiresAt = new Date(
      Math.min(
        createdAt.getTime() + 3600000,
        Date.parse(grant.groupExpiresAt),
        imageExpiry,
      ),
    );
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= createdAt)
      throw new WsException('Group expired');
    const saved = await this.messages.findOneAndUpdate(
      { groupId: grant.groupId, id: body.id },
      {
        $setOnInsert: {
          groupId: grant.groupId,
          id: body.id,
          from: userId,
          version: grant.version,
          ...(body.attachmentId ? { attachmentId: body.attachmentId } : {}),
          copies: body.copies.map((copy) => ({
            to: copy.to,
            payload: {
              type: copy.payload.type,
              body: copy.payload.body,
              registrationId: copy.payload.registrationId,
            },
          })),
          createdAt,
          expiresAt,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    if (
      !saved ||
      saved.from !== userId ||
      saved.attachmentId !== body.attachmentId ||
      saved.expiresAt <= createdAt
    )
      throw new WsException('Message id unavailable');
    for (const copy of saved.copies)
      server
        .to(`user:${copy.to}`)
        .emit('GROUP_MESSAGE', this.envelope(saved, copy.to));
    return {
      success: true,
      createdAt: saved.createdAt.toISOString(),
      expiresAt: saved.expiresAt.toISOString(),
    };
  }
  private validateCopies(userId: string, body: GroupSend, grant: GroupGrant) {
    if (
      !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(
        body.id || '',
      ) ||
      body.version !== grant.version ||
      !Array.isArray(body.copies)
    )
      throw new WsException('Invalid group message');
    const recipients = new Set<string>(
      grant.members.map((member) => member.id).filter((id) => id !== userId),
    );
    if (body.copies.length !== recipients.size || body.copies.length > 19)
      throw new WsException('Encrypt for every group member');
    for (const copy of body.copies) {
      if (
        !recipients.delete(copy?.to) ||
        ![1, 3].includes(copy.payload?.type) ||
        typeof copy.payload?.body !== 'string' ||
        !copy.payload.body.length ||
        copy.payload.body.length > 50000 ||
        !Number.isInteger(copy.payload.registrationId) ||
        copy.payload.registrationId < 0
      )
        throw new WsException('Invalid encrypted group copy');
    }
  }
  private async imageExpiry(
    userId: string,
    body: GroupSend,
    grant: GroupGrant,
    createdAt: Date,
  ) {
    let imageExpiry = Infinity;
    if (body.attachmentId !== undefined) {
      if (
        typeof body.attachmentId !== 'string' ||
        !/^[a-f\d]{24}$/i.test(body.attachmentId)
      )
        throw new WsException('One group image is required');
      const image = await this.connection
        .db!.collection<AttachmentRecord>('attachments')
        .findOne({
          _id: new mongo.ObjectId(body.attachmentId),
          ownerId: userId,
          groupId: grant.groupId,
          version: grant.version,
          messageId: body.id,
          public: { $ne: true },
          expiresAt: { $gt: createdAt },
        });
      if (
        !image ||
        !Array.isArray(image.recipientIds) ||
        !grant.members.every((member) =>
          image.recipientIds!.includes(member.id),
        )
      )
        throw new WsException(
          'Group image unavailable or not owned by this message',
        );
      imageExpiry = image.expiresAt.getTime();
    }
    return imageExpiry;
  }
  async history(
    userId: string,
    body: Pick<GroupSend, 'ticket' | 'groupId'> & { cursor?: string },
  ) {
    await this.verify(userId, body);
    if (
      body.cursor &&
      (typeof body.cursor !== 'string' || !/^[a-f\d]{24}$/i.test(body.cursor))
    )
      throw new WsException('Invalid history cursor');
    const rows = await this.messages
      .find({
        groupId: body.groupId,
        'copies.to': userId,
        expiresAt: { $gt: new Date() },
        ...(body.cursor
          ? { _id: { $gt: new mongo.ObjectId(body.cursor) } }
          : {}),
      })
      .sort({ _id: 1 })
      .limit(51)
      .toArray();
    return {
      success: true,
      items: rows.slice(0, 50).map((row) => this.envelope(row, userId)),
      nextCursor: rows.length > 50 ? String(rows[49]._id) : null,
    };
  }
}
