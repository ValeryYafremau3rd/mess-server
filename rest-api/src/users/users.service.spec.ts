import { Test, TestingModule } from '@nestjs/testing';
import { UsersService } from './users.service';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from './user.entity';
import { SearchService } from '../search/search.service';
import { AccountExpiryService } from './account-expiry.service';

describe('UsersService', () => {
  let service: UsersService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getRepositoryToken(User), useValue: {} },
        { provide: SearchService, useValue: {} },
        { provide: AccountExpiryService, useValue: {} },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('renews the inactivity deadline without changing account creation time', async () => {
    const createdAt = new Date(0);
    const user = { id: 7, name: 'User', createdAt };
    const repository = {
      update: jest
        .fn<Promise<{ affected: number }>, [unknown, { expiresAt: Date }]>()
        .mockResolvedValue({ affected: 1 }),
      findOneBy: jest.fn().mockResolvedValue(user),
    };
    const search = { updateUser: jest.fn() };
    const activeService = new UsersService(
      repository as any,
      search as any,
      {} as any,
    );
    const before = Date.now();
    await expect(activeService.heartbeat(7)).resolves.toEqual(user);
    const update = repository.update.mock.calls[0][1];
    expect(update.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 86460000,
    );
    expect(update.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 86460000,
    );
    expect(update).not.toHaveProperty('createdAt');
    expect(search.updateUser).toHaveBeenCalledWith(user);
  });
});
