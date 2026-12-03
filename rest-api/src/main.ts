import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  const httpAdapter = app.getHttpAdapter();
  (httpAdapter.getInstance() as import('express').Express).set('etag', false);

  app.enableCors({
    origin: '*',
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
  });

  await app.listen(Number(process.env.REST_PORT || process.env.PORT || 3000));
}
void bootstrap();
