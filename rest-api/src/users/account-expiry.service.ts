import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, MoreThan, Repository } from 'typeorm';
import { User } from './user.entity';
import { SearchService } from '../search/search.service';
import { ChannelsService } from '../channels/channels.service';

@Injectable()
export class AccountExpiryService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AccountExpiryService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly search: SearchService,
    private readonly channels: ChannelsService,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.sweep(), 60000);
    this.timer.unref();
    void this.sweep();
    void this.backfillSearch();
  }

  async backfillSearch() {
    try {
      // Populate expiry for accounts indexed before this feature was added.
      const users = await this.users.findBy({
        expiresAt: MoreThan(new Date()),
      });
      for (const user of users) await this.search.createUser(user);
      await this.channels.backfillSearch();
    } catch (error) {
      this.logger.warn(
        `Account search expiry backfill failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      const expired = await this.users.find({
        where: { expiresAt: LessThanOrEqual(new Date()) },
        take: 100,
      });
      for (const user of expired) {
        try {
          await this.remove(user.id, true);
        } catch (error) {
          this.logger.warn(
            `Expired account ${user.id} cleanup will retry: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } catch (error) {
      this.logger.warn(
        `Account cleanup will retry: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }

  async remove(id: number, expiredOnly = false) {
    await this.users.manager.transaction(async (manager) => {
      const user = await manager.findOne(User, {
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user || (expiredOnly && user.expiresAt > new Date())) return;
      await this.channels.removeOwned(id);
      // Retain the account for retry if external cleanup fails.
      await this.search.deleteUser(id);
      await manager.query(
        'DELETE FROM user_contacts WHERE "userId" = $1 OR "contactId" = $1',
        [id],
      );
      await manager.delete(User, id);
    });
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
