import { ChannelsRealtimeService } from './channels-realtime.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

describe('MongoDB channel messages', () => {
  const id = '01234567-89ab-cdef-0123-456789abcdef';
  function setup() {
    const posts = {
      findOneAndUpdate: jest.fn(
        (_filter: unknown, update: { $setOnInsert: object }) =>
          Promise.resolve({
            _id: 'stored',
            ...update.$setOnInsert,
          }),
      ),
      find: jest.fn(),
      createIndex: jest.fn(),
    };
    const jwt = new JwtService({ secret: 'test' });
    const attachments = { findOne: jest.fn() };
    const service = new ChannelsRealtimeService(
      {
        db: {
          collection: (name) => (name === 'attachments' ? attachments : posts),
        },
      } as any,
      jwt,
      new ConfigService({ JWT_SECRET: 'test', ISSUER_ID: 'issuer' }),
    );
    const emit = jest.fn();
    service.attach({ to: jest.fn(() => ({ emit })) } as any);
    const client = {
      data: { user: { sub: '42' } },
      rooms: new Set(['user:42', 'channel:2']),
      emit: jest.fn(),
      join: jest.fn(),
      leave: jest.fn(),
    };
    const snapshot = (publishers: any[] = []) => ({
      ids: ['1'],
      ticket: jwt.sign(
        {
          sub: '42',
          rooms: ['1'],
          publishers,
          iss: 'issuer/channel-rooms',
          aud: 'channel-rooms',
        },
        { expiresIn: 300 },
      ),
    });
    return { posts, service, client, snapshot, emit, attachments };
  }
  it('verifies signed rooms and rejects forged subscription lists', async () => {
    const { service, client, snapshot } = setup();
    try {
      const grant = snapshot();
      await service.sync(client, grant);
      expect(client.join).toHaveBeenCalledWith('channel:1');
      expect(client.leave).toHaveBeenCalledWith('channel:2');
      await expect(
        service.sync(client, { ...grant, ids: ['9'] }),
      ).rejects.toThrow();
    } finally {
      clearTimeout(
        (client.data as { channelGrantTimer?: ReturnType<typeof setTimeout> })
          .channelGrantTimer,
      );
    }
  });
  it('requires a signed owner grant and stores/delivers text with one-hour expiry', async () => {
    const { service, client, snapshot, posts, emit } = setup();
    const body = { channelId: '1', id, message: 'Broadcast' };
    await expect(service.publish(client, body)).rejects.toThrow(
      'Only the active channel owner',
    );
    try {
      await service.sync(
        client,
        snapshot([
          {
            id: '1',
            name: 'Owner',
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          },
        ]),
      );
      const result = await service.publish(client, body);
      expect(Date.parse(result.expiresAt) - Date.parse(result.createdAt)).toBe(
        3600000,
      );
      expect(emit).toHaveBeenCalledWith('CHANNEL_POST', result);
      expect(posts.findOneAndUpdate).toHaveBeenCalledTimes(1);
      await expect(
        service.publish(client, { ...body, message: 'x'.repeat(4001) }),
      ).rejects.toThrow();
      (
        client.data as { channelGrantExpiresAt?: number }
      ).channelGrantExpiresAt = 0;
      await expect(service.publish(client, body)).rejects.toThrow();
    } finally {
      clearTimeout(
        (client.data as { channelGrantTimer?: ReturnType<typeof setTimeout> })
          .channelGrantTimer,
      );
    }
  });
  it('retrieves unexpired history from MongoDB with cursor pagination', async () => {
    const { service, posts } = setup();
    const rows = Array.from({ length: 51 }, (_, n) => ({
      _id: String(n),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 1000),
    }));
    const query = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue(rows),
    };
    posts.find.mockReturnValue(query);
    const page = await service.history({ channelId: '1' });
    expect(page.items).toHaveLength(50);
    expect(page.nextCursor).toBe('49');
    expect(posts.find).toHaveBeenCalledWith({
      channelId: '1',
      expiresAt: { $gt: expect.any(Date) as unknown },
    });
    await expect(
      service.history({ channelId: '1', cursor: 'invalid' }),
    ).rejects.toThrow();
  });
  it('publishes image-only posts from a scoped public attachment and rejects private/missing attachments', async () => {
    const { service, client, snapshot, attachments, posts } = setup();
    const attachmentId = '0123456789abcdef01234567';
    try {
      await service.sync(
        client,
        snapshot([
          {
            id: '1',
            name: 'Owner',
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          },
        ]),
      );
      const body = { channelId: '1', id, message: '', attachmentId };
      await expect(service.publish(client, body)).rejects.toThrow(
        'Channel image unavailable',
      );
      expect(posts.findOneAndUpdate).not.toHaveBeenCalled();
      attachments.findOne.mockResolvedValue({
        _id: attachmentId,
        messageId: id,
        mediaType: 'image/png',
        bytes: 100,
        expiresAt: new Date(Date.now() + 60000),
      });
      const result = await service.publish(client, body);
      expect(result.image).toMatchObject({
        public: true,
        id: attachmentId,
        mediaType: 'image/png',
      });
      expect(Date.parse(result.expiresAt)).toBe(
        Date.parse(result.image!.expiresAt),
      );
      expect(attachments.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          public: true,
          channelId: '1',
          ownerId: '42',
          messageId: id,
        }),
      );
    } finally {
      clearTimeout(
        (client.data as { channelGrantTimer?: ReturnType<typeof setTimeout> })
          .channelGrantTimer,
      );
    }
  });
});
