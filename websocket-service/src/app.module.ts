import { Module } from '@nestjs/common';
import { ChatGateway } from './gateways/chat.gateway';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { MongooseModule } from '@nestjs/mongoose';
import { MessagesModule } from './messages/message.module';
import { AuthService } from './auth/auth.service';
import { KeyModule } from './keys/key.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { WsJwtGuard } from './auth/ws-jwt.guard';
import { ChannelsRealtimeService } from './channels/channels-realtime.service';
import { GroupsMessageService } from './groups/groups-message.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    JwtModule.register({}),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>('MONGODB_URI'),
        family: Number(configService.get('MONGODB_FAMILY', 0)),
      }),
    }),
    MessagesModule,
    KeyModule,
  ],
  controllers: [AppController],
  providers: [
    ChatGateway,
    AppService,
    AuthService,
    WsJwtGuard,
    ChannelsRealtimeService,
    GroupsMessageService,
  ],
})
export class AppModule {}
