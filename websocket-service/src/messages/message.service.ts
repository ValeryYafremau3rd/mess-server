import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Types } from 'mongoose';
import { Message, MESSAGE_TTL_SECONDS } from './message.schema';
import type { MessagePayload } from './message.type';
import { WsException } from '@nestjs/websockets';

@Injectable()
export class MessagesService implements OnModuleInit {
  constructor(
    @InjectModel(Message.name) private messageModel: Model<Message>,
  ) {}

  async onModuleInit() {
    try {
      await this.messageModel.collection.createIndex(
        { createdAt: 1 },
        { expireAfterSeconds: MESSAGE_TTL_SECONDS },
      );
    } catch (error) {
      if (![85, 86].includes((error as { code?: number }).code || 0))
        throw error;
      await this.messageModel.db.db!.command({
        collMod: this.messageModel.collection.collectionName,
        index: {
          keyPattern: { createdAt: 1 },
          expireAfterSeconds: MESSAGE_TTL_SECONDS,
        },
      });
    }
    await this.messageModel.createIndexes();
  }

  async addMessage(data: MessagePayload) {
    const saved = await this.messageModel.findOneAndUpdate(
      { from: data.from, id: data.id },
      { $setOnInsert: data },
      { upsert: true, new: true, runValidators: true },
    );
    if (saved.to !== data.to || saved.payload.body !== data.payload.body) {
      throw new WsException('Message ID already used');
    }
    return saved;
  }

  async validAttachment(
    id: string,
    from: string,
    to: string,
    messageId: string,
  ) {
    return Boolean(
      await this.messageModel.db.db!.collection('attachments').findOne(
        {
          _id: new Types.ObjectId(id),
          ownerId: from,
          recipientId: to,
          messageId,
          expiresAt: { $gt: new Date() },
        },
        { projection: { _id: 1 } },
      ),
    );
  }

  async getPendingMessages(userId: string) {
    // The TTL monitor runs asynchronously; never deliver expired records.
    return this.messageModel
      .find({
        to: userId,
        createdAt: { $gt: new Date(Date.now() - MESSAGE_TTL_SECONDS * 1000) },
      })
      .sort({ createdAt: 1, _id: 1 })
      .lean()
      .exec();
  }

  async acknowledge(userId: string, messageId: string) {
    if (!/^[a-f\d]{24}$/i.test(messageId)) return { success: false };
    await this.messageModel.deleteOne({ _id: messageId, to: userId }).exec();
    return { success: true };
  }
}
