import { ChannelSearchService } from './channel-search.service';

describe('Elasticsearch-only channel search', () => {
  it('reads the public channel record from Elasticsearch without database access', async () => {
    const elasticsearch = {
      search: jest.fn().mockResolvedValue({
        hits: {
          hits: [
            {
              _source: {
                id: '9',
                name: 'Public News',
                description: '',
                ownerId: '2',
                ownerName: 'Owner',
                subscriberCount: 3,
                expiresAt: new Date(Date.now() + 86400000).toISOString(),
              },
              sort: [1000, '9'],
            },
          ],
        },
      }),
    };
    const result = await new ChannelSearchService(elasticsearch as any).search(
      'News',
      50,
      null as any,
    );
    expect(elasticsearch.search).toHaveBeenCalledWith(
      expect.objectContaining({ index: 'channels', search_after: undefined }),
      { ignore: [404] },
    );
    expect(result.items[0]).toMatchObject({
      id: '9',
      ownerName: 'Owner',
      subscriberCount: 3,
    });
    expect(result.items[0]).not.toHaveProperty('subscribed');
  });
});
