import { MessagesService } from './message.service';
import { MessageSchema, MESSAGE_TTL_SECONDS } from './message.schema';

describe('encrypted message retention', () => {
  it('declares a one-hour MongoDB TTL index', () => {
    expect(MessageSchema.indexes()).toContainEqual([
      { createdAt: 1 },
      expect.objectContaining({ expireAfterSeconds: 3600 }),
    ]);
  });

  it('updates an existing TTL index when retention changes', async () => {
    const model = {
      collection: {
        collectionName: 'messages',
        createIndex: jest.fn().mockRejectedValue({ code: 85 }),
      },
      db: { db: { command: jest.fn().mockResolvedValue({ ok: 1 }) } },
      createIndexes: jest.fn().mockResolvedValue([]),
    };
    await new MessagesService(model as any).onModuleInit();
    expect(model.db.db.command).toHaveBeenCalledWith({
      collMod: 'messages',
      index: { keyPattern: { createdAt: 1 }, expireAfterSeconds: 3600 },
    });
    expect(model.createIndexes).toHaveBeenCalled();
  });

  it('filters expired pending messages without deleting unacknowledged messages', async () => {
    const query = {
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    const model = { find: jest.fn().mockReturnValue(query) };
    const service = new MessagesService(model as any);
    await service.getPendingMessages('recipient');
    const filter = (
      model.find.mock.calls as [{ to: string; createdAt: { $gt: Date } }][]
    )[0][0];
    expect(filter.to).toBe('recipient');
    expect(
      Math.abs(
        filter.createdAt.$gt.getTime() -
          (Date.now() - MESSAGE_TTL_SECONDS * 1000),
      ),
    ).toBeLessThan(1000);
    expect(query.sort).toHaveBeenCalledWith({ createdAt: 1, _id: 1 });
  });

  it('restricts delivery acknowledgement to the authenticated recipient', async () => {
    const model = {
      deleteOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const service = new MessagesService(model as any);
    await service.acknowledge('recipient', '0123456789abcdef01234567');
    expect(model.deleteOne).toHaveBeenCalledWith({
      _id: '0123456789abcdef01234567',
      to: 'recipient',
    });
    expect(await service.acknowledge('recipient', 'invalid')).toEqual({
      success: false,
    });
    expect(model.deleteOne).toHaveBeenCalledTimes(1);
  });
});
