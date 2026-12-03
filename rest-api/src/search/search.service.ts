import { Injectable } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';

interface SearchUser {
  id: string | number;
  name: string;
  expiresAt: Date | string;
}
interface SearchChannel extends SearchUser {
  description: string;
  ownerId: string | number;
  ownerName: string;
  subscriberCount: number;
}
@Injectable()
export class SearchService {
  constructor(private readonly esService: ElasticsearchService) {}

  async createUser(user: SearchUser) {
    await this.esService.index({
      index: 'users',
      id: String(user.id),
      document: {
        id: String(user.id),
        name: user.name,
        updatedAt: new Date(),
        expiresAt: user.expiresAt,
      },
    });
  }

  async updateUser(user: SearchUser) {
    await this.esService.update({
      index: 'users',
      id: String(user.id),
      doc: {
        name: user.name,
        updatedAt: new Date(),
        expiresAt: user.expiresAt,
      },
    });
  }

  async deleteUser(id: string | number) {
    await this.esService.delete(
      {
        index: 'users',
        id: String(id),
      },
      { ignore: [404] },
    );
  }

  async indexChannel(channel: SearchChannel) {
    await this.esService.index(
      {
        index: 'channels',
        id: String(channel.id),
        document: {
          id: String(channel.id),
          name: channel.name,
          description: channel.description,
          ownerId: String(channel.ownerId),
          ownerName: channel.ownerName,
          subscriberCount: channel.subscriberCount,
          expiresAt: channel.expiresAt,
          updatedAt: new Date(),
        },
      },
      { requestTimeout: 5000 },
    );
  }

  async deleteChannel(id: number) {
    await this.esService.delete(
      { index: 'channels', id: String(id) },
      { ignore: [404], requestTimeout: 5000 },
    );
  }
}
