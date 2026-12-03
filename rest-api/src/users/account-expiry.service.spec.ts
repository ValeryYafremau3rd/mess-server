import { AccountExpiryService } from './account-expiry.service';
import { User } from './user.entity';

describe('account cleanup', () => {
  it('rechecks a renewed account under lock before cleanup', async () => {
    const manager = {
      findOne: jest.fn().mockResolvedValue({
        id: 42,
        expiresAt: new Date(Date.now() + 86400000),
      }),
      delete: jest.fn(),
    };
    const users = {
      manager: {
        transaction: (callback: (value: typeof manager) => Promise<void>) =>
          callback(manager),
      },
    };
    const search = { deleteUser: jest.fn() };
    const channels = { removeOwned: jest.fn() };
    await new AccountExpiryService(
      users as any,
      search as any,
      channels as any,
    ).remove(42, true);
    expect(channels.removeOwned).not.toHaveBeenCalled();
    expect(search.deleteUser).not.toHaveBeenCalled();
    expect(manager.delete).not.toHaveBeenCalled();
  });
  it('removes the expired account, contact links, search entry and owned channels', async () => {
    const manager = {
      query: jest.fn(),
      delete: jest.fn(),
      findOne: jest.fn().mockResolvedValue({ id: 42, expiresAt: new Date(0) }),
    };
    const users = {
      find: jest.fn().mockResolvedValue([{ id: 42 }]),
      manager: {
        delete: jest.fn(),
        transaction: jest.fn(
          (
            callback: (transactionManager: typeof manager) => Promise<unknown>,
          ) => callback(manager),
        ),
      },
    };
    const search = { deleteUser: jest.fn() };
    const removeOwned = jest.fn();
    const removeExpired = jest.fn();
    const service = new AccountExpiryService(
      users as any,
      search as any,
      { removeOwned, removeExpired } as any,
    );
    await service.sweep();
    expect(search.deleteUser).toHaveBeenCalledWith(42);
    expect(removeOwned).toHaveBeenCalledWith(42);
    expect(removeExpired).not.toHaveBeenCalled();
    expect(users.manager.delete).not.toHaveBeenCalled();
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM user_contacts'),
      [42],
    );
    expect(manager.delete).toHaveBeenCalledWith(User, 42);
  });

  it('retains the expired SQL row for retry when external cleanup fails', async () => {
    const transaction = jest.fn(
      (callback: (manager: unknown) => Promise<unknown>) =>
        callback({
          findOne: jest
            .fn()
            .mockResolvedValue({ id: 42, expiresAt: new Date(0) }),
        }),
    );
    const users = {
      find: jest.fn().mockResolvedValue([{ id: 42 }]),
      manager: { transaction, delete: jest.fn() },
    };
    const search = {
      deleteUser: jest.fn().mockRejectedValue(new Error('Search unavailable')),
    };
    const service = new AccountExpiryService(
      users as any,
      search as any,
      { removeOwned: jest.fn(), removeExpired: jest.fn() } as any,
    );
    await service.sweep();
    expect(transaction).toHaveBeenCalled();
    await service.sweep();
    expect(search.deleteUser).toHaveBeenCalledTimes(2);
  });
});
