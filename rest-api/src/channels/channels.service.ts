import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Channel, ChannelSubscription } from './channel.entity';
import { SearchService } from '../search/search.service';
import { JwtService } from '@nestjs/jwt';
import { conversationProfile } from '../common/conversation-profile';

interface ChannelRow {
  id: number;
  name: string;
  description: string;
  logo: string | null;
  ownerId: number;
  ownerName: string;
  createdAt: Date;
  expiresAt: Date;
  subscribed: boolean;
  subscriberCount: string | number;
}
@Injectable()
export class ChannelsService {
  constructor(
    @InjectRepository(Channel) private readonly channels: Repository<Channel>,
    @InjectRepository(ChannelSubscription)
    private readonly subscriptions: Repository<ChannelSubscription>,
    private readonly config: ConfigService,
    private readonly search: SearchService,
    private readonly jwt: JwtService,
  ) {}

  private listing(userId: number) {
    const membership =
      'EXISTS (SELECT 1 FROM channel_subscriptions s WHERE s."channelId" = channel.id AND s."userId" = :viewer)';
    const count =
      '(SELECT COUNT(*) FROM channel_subscriptions s INNER JOIN users u ON u.id = s."userId" WHERE s."channelId" = channel.id AND u."expiresAt" > :now)';
    return this.channels
      .createQueryBuilder('channel')
      .innerJoin('channel.owner', 'owner')
      .select('channel.id', 'id')
      .addSelect('channel.name', 'name')
      .addSelect('channel.description', 'description')
      .addSelect('channel.logo', 'logo')
      .addSelect('channel.ownerId', 'ownerId')
      .addSelect('owner.name', 'ownerName')
      .addSelect('owner."expiresAt"', 'expiresAt')
      .addSelect('channel.createdAt', 'createdAt')
      .addSelect(membership, 'subscribed')
      .addSelect(count, 'subscriberCount')
      .where('owner.expiresAt > :now', { now: new Date() })
      .setParameter('viewer', userId);
  }
  private view(row: ChannelRow, userId: number) {
    return {
      ...row,
      id: String(row.id),
      ownerId: String(row.ownerId),
      isOwner: Number(row.ownerId) === userId,
      subscriberCount: Number(row.subscriberCount),
    };
  }
  async list(userId: number, cursor?: string) {
    if (cursor && !/^\d+$/.test(cursor))
      throw new BadRequestException('Invalid channel cursor');
    const query = this.listing(userId);
    query.andWhere(
      'EXISTS (SELECT 1 FROM channel_subscriptions s WHERE s."channelId" = channel.id AND s."userId" = :viewer)',
    );
    if (cursor)
      query.andWhere('channel.id < :cursor', { cursor: Number(cursor) });
    const rows = await query
      .orderBy('channel.id', 'DESC')
      .limit(51)
      .getRawMany<ChannelRow>();
    return {
      items: rows.slice(0, 50).map((row) => this.view(row, userId)),
      nextCursor: rows.length > 50 ? String(rows[49].id) : null,
    };
  }
  async get(userId: number, id: number) {
    const row = await this.listing(userId)
      .andWhere('channel.id = :id', { id })
      .getRawOne<ChannelRow>();
    if (!row) throw new NotFoundException('Channel unavailable or deleted');
    return this.view(row, userId);
  }
  async subscriptionIds(userId: number, accountExpiry: Date) {
    const rows = await this.subscriptions
      .createQueryBuilder('subscription')
      .innerJoin('subscription.channel', 'channel')
      .innerJoin('channel.owner', 'owner')
      .select('subscription.channelId', 'id')
      .addSelect('owner."expiresAt"', 'expiresAt')
      .where('subscription.userId = :userId', { userId })
      .andWhere('owner.expiresAt > :now', { now: new Date() })
      .getRawMany<{ id: number; expiresAt: Date }>();
    const ids = rows.map((row) => String(row.id));
    const expires = Math.min(
      Math.floor(Date.now() / 1000) + 300,
      Math.floor(accountExpiry.getTime() / 1000),
      ...rows.map((row) =>
        Math.floor(new Date(row.expiresAt).getTime() / 1000),
      ),
    );
    const owned = await this.channels.find({
      where: { ownerId: userId },
      relations: { owner: true },
    });
    const publishers = owned
      .filter((channel) => channel.owner.expiresAt > new Date())
      .map((channel) => ({
        id: String(channel.id),
        name: channel.owner.name,
        expiresAt: channel.owner.expiresAt.toISOString(),
      }));
    const ticket = this.jwt.sign({
      sub: String(userId),
      rooms: ids,
      publishers,
      exp: expires,
      iss: this.config.getOrThrow<string>('ISSUER_ID') + '/channel-rooms',
      aud: 'channel-rooms',
    });
    return { ids, ticket, expiresAt: new Date(expires * 1000).toISOString() };
  }
  async create(
    userId: number,
    body: Parameters<typeof conversationProfile>[0],
    image?: Buffer,
  ) {
    const profile = await conversationProfile(body, image);
    const channel = await this.channels.manager.transaction(async (manager) => {
      const saved = await manager.save(
        Channel,
        manager.create(Channel, { ...profile, ownerId: userId }),
      );
      await manager.save(ChannelSubscription, { channelId: saved.id, userId });
      return saved;
    });
    await this.search.indexChannel(await this.get(userId, channel.id));
    return this.get(userId, channel.id);
  }
  async update(
    userId: number,
    id: number,
    body: Parameters<typeof conversationProfile>[0],
    image?: Buffer,
  ) {
    const channel = await this.get(userId, id);
    if (!channel.isOwner)
      throw new ForbiddenException('Only the owner can edit the channel');
    const profile = await conversationProfile(body, image, channel);
    await this.channels.update(id, profile);
    const updated = await this.get(userId, id);
    await this.search.indexChannel(updated);
    return updated;
  }
  async subscribe(userId: number, id: number) {
    await this.get(userId, id);
    await this.subscriptions.upsert({ channelId: id, userId }, [
      'channelId',
      'userId',
    ]);
    await this.search.indexChannel(await this.get(userId, id));
    return this.get(userId, id);
  }
  async unsubscribe(userId: number, id: number) {
    const channel = await this.get(userId, id);
    if (channel.isOwner)
      throw new BadRequestException(
        'The owner stays subscribed to their channel',
      );
    await this.subscriptions.delete({ channelId: id, userId });
    await this.search.indexChannel(await this.get(userId, id));
    return this.get(userId, id);
  }
  async remove(userId: number, id: number) {
    await this.channels.manager.transaction(async (manager) => {
      const channel = await manager.findOne(Channel, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!channel)
        throw new NotFoundException('Channel unavailable or deleted');
      if (channel.ownerId !== userId)
        throw new ForbiddenException('Only the owner can delete this channel');
      // Keep the PostgreSQL row available for retry if indexing is unavailable.
      await this.search.deleteChannel(id);
      await manager.delete(Channel, id);
    });
    return { success: true };
  }
  async removeOwned(userId: number) {
    for (const channel of await this.channels.findBy({ ownerId: userId }))
      await this.remove(userId, channel.id);
  }
  async backfillSearch() {
    for (const channel of await this.channels.find({
      relations: { owner: true },
    })) {
      if (channel.owner.expiresAt > new Date())
        await this.search.indexChannel(
          await this.get(channel.ownerId, channel.id),
        );
    }
  }
}
