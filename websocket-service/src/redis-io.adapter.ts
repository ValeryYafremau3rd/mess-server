import { IoAdapter } from '@nestjs/platform-socket.io';
import { Server, ServerOptions } from 'socket.io';
import { createClient, RedisClientType } from 'redis';
import { createAdapter } from '@socket.io/redis-adapter';
import * as dotenv from 'dotenv';
import { MemoryPresenceStore } from './presence.store';
dotenv.config();

export const redisEnabled =
  process.env.NODE_ENV !== 'development' ||
  process.env.REDIS_ENABLED === 'true';

export const redisClient: RedisClientType | null = redisEnabled
  ? createClient({ url: process.env.REDIS_URL })
  : null;

export const presenceStore = redisClient ?? new MemoryPresenceStore();

export class RedisIoAdapter extends IoAdapter {
  private adapterConstructor: ReturnType<typeof createAdapter>;

  async connectToRedis(): Promise<void> {
    if (!redisClient) return;
    const subClient = redisClient.duplicate();
    await Promise.all([redisClient.connect(), subClient.connect()]);
    this.adapterConstructor = createAdapter(redisClient, subClient);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    server.adapter(this.adapterConstructor);
    return server;
  }
}
