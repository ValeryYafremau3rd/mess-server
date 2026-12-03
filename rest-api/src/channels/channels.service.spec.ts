import { ChannelsService } from './channels.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

describe('channel profile editing', () => {
  it('requires ownership, preserves the logo and updates the Elasticsearch record', async () => {
    const channels = { update: jest.fn() },
      search = { indexChannel: jest.fn() };
    const service = new ChannelsService(
      channels as any,
      {} as any,
      new ConfigService(),
      search as any,
      new JwtService(),
    );
    const current = {
      id: '8',
      ownerId: '1',
      isOwner: false,
      name: 'Old name',
      description: '',
      logo: 'stored-logo',
      subscriberCount: 1,
      ownerName: 'Owner',
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 86400000),
      subscribed: true,
    };
    const get = jest.spyOn(service, 'get').mockResolvedValue(current);
    await expect(service.update(2, 8, { name: 'Changed' })).rejects.toThrow(
      'Only the owner',
    );
    expect(channels.update).not.toHaveBeenCalled();
    const updated = { ...current, isOwner: true, name: 'Changed' };
    get
      .mockResolvedValueOnce({ ...current, isOwner: true })
      .mockResolvedValueOnce(updated);
    expect(await service.update(1, 8, { name: 'Changed', ownerId: 9 })).toEqual(
      updated,
    );
    expect(channels.update).toHaveBeenCalledWith(8, {
      name: 'Changed',
      description: '',
      logo: 'stored-logo',
    });
    expect(search.indexChannel).toHaveBeenCalledWith(updated);
  });
  it('keeps channel state for retry when Elasticsearch deletion fails', async () => {
    const manager = {
      findOne: jest.fn().mockResolvedValue({ id: 8, ownerId: 1 }),
      delete: jest.fn(),
    };
    const channels = {
      manager: {
        transaction: jest.fn(
          (
            callback: (transactionManager: typeof manager) => Promise<unknown>,
          ) => callback(manager),
        ),
      },
    };
    const search = {
      deleteChannel: jest
        .fn()
        .mockRejectedValue(new Error('Search unavailable')),
    };
    const service = new ChannelsService(
      channels as any,
      {} as any,
      new ConfigService(),
      search as any,
      new JwtService(),
    );
    await expect(service.remove(1, 8)).rejects.toThrow('Search unavailable');
    expect(manager.delete).not.toHaveBeenCalled();
  });
});
