import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './user.entity';
import { AuthModule } from '../auth/auth.module';
import { AccountExpiryService } from './account-expiry.service';
import { ChannelsModule } from '../channels/channels.module';
/*import { ClientsModule, Transport } from '@nestjs/microservices';
import { ConfigService } from '@nestjs/config';*/

@Module({
  imports: [
    /*ClientsModule.registerAsync([
      {
        name: 'STORE_SERVICE',
        inject: [ConfigService],
        useFactory: (configService: ConfigService) => ({
          transport: Transport.REDIS,
          options: {
            host: configService.get<string>('REDIS_HOST'),
            port: 6379,
          },
        }),
      },
    ]),*/
    TypeOrmModule.forFeature([User]),
    AuthModule,
    ChannelsModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, AccountExpiryService],
})
export class UsersModule {}
