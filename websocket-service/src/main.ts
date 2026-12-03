import { NestFactory } from '@nestjs/core';
import { RedisIoAdapter, redisEnabled } from './redis-io.adapter';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  if (redisEnabled) {
    const redisIoAdapter = new RedisIoAdapter(app);
    await redisIoAdapter.connectToRedis();
    app.useWebSocketAdapter(redisIoAdapter);
  }

  await app.listen(
    Number(process.env.WEBSOCKET_PORT || process.env.PORT || 3002),
  );
  console.log(`Application is running on: ${await app.getUrl()}`);
}
void bootstrap();
