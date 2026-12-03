import { BadRequestException, Injectable } from '@nestjs/common';
import { ElasticsearchService } from '@nestjs/elasticsearch';
import type { ChannelSearchPage } from './channel.model';

type ChannelDocument = {
  id: string;
  name: string;
  description: string;
  ownerId: string;
  ownerName: string;
  subscriberCount: number;
  expiresAt: string;
};
@Injectable()
export class ChannelSearchService {
  constructor(private readonly elasticsearch: ElasticsearchService) {}

  async search(
    name: string,
    limit: number,
    cursor?: string[],
  ): Promise<ChannelSearchPage> {
    if (
      typeof name !== 'string' ||
      name.length > 80 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      (cursor &&
        (!Array.isArray(cursor) ||
          cursor.length !== 2 ||
          cursor.some(
            (value) => typeof value !== 'string' || value.length > 100,
          )))
    ) {
      throw new BadRequestException('Invalid channel search');
    }
    const result = await this.elasticsearch.search<Partial<ChannelDocument>>(
      {
        index: 'channels',
        size: limit + 1,
        query: {
          bool: {
            must: [
              {
                wildcard: {
                  'name.keyword': {
                    value: `*${name
                      .trim()
                      .toLowerCase()
                      .replace(/[\\*?]/g, '\\$&')}*`,
                    case_insensitive: true,
                  },
                },
              },
            ],
          },
        },
        sort: [
          { updatedAt: { order: 'desc' } },
          { 'id.keyword': { order: 'desc' } },
        ],
        search_after: cursor ?? undefined,
      },
      { ignore: [404] },
    );
    const hits = result.hits?.hits || [];
    return {
      items: hits.slice(0, limit).map((hit) => {
        const source = hit._source || {};
        return {
          id: String(source.id || hit._id),
          name: source.name || '',
          description: source.description || '',
          ownerId: String(source.ownerId),
          ownerName: source.ownerName || 'Channel owner',
          subscriberCount: Number(source.subscriberCount || 0),
          expiresAt: new Date(source.expiresAt || 0),
        };
      }),
      nextCursor:
        hits.length > limit ? hits[limit - 1].sort!.map(String) : null,
    };
  }
}
