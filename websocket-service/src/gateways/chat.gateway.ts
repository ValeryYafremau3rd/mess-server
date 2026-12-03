import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WsException,
} from '@nestjs/websockets';
import { Server } from 'socket.io';
import { UseGuards, UsePipes, ValidationPipe } from '@nestjs/common';
import { presenceStore } from '../redis-io.adapter';
import { GetUserId } from '../auth/userId.decorator';
import { WsJwtGuard } from '../auth/ws-jwt.guard';
import { AuthService } from '../auth/auth.service';
import { MessagesService } from '../messages/message.service';
import { IncomingMessageDto, MessageType } from '../messages/message.dto';
import { KeyService } from '../keys/key.service';
import { SignalGateway } from './signal.gateway';
import { ChannelsRealtimeService } from '../channels/channels-realtime.service';
import { GroupsMessageService } from '../groups/groups-message.service';
import type { GroupSend, MessagingSocket } from '../messages/realtime.types';

@UseGuards(WsJwtGuard)
@WebSocketGateway({ cors: { origin: '*' }, transports: ['websocket'] })
export class ChatGateway
  extends SignalGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;
  private readonly ONLINE_TTL = 60;

  constructor(
    private readonly messagesService: MessagesService,
    private readonly authService: AuthService,
    readonly keyService: KeyService,
    private readonly channels: ChannelsRealtimeService,
    private readonly groups: GroupsMessageService,
  ) {
    super();
  }

  afterInit(server: Server) {
    this.channels.attach(server);
    server.use((client, next) => {
      void this.authenticate(client as MessagingSocket, next);
    });
  }
  private async authenticate(
    client: MessagingSocket,
    next: (error?: Error) => void,
  ) {
    const token: unknown = client.handshake.auth?.token;
    const user =
      typeof token === 'string'
        ? await this.authService.validateToken(token)
        : null;
    if (!user) return next(new Error('Unauthorized'));
    client.data.user = user;
    next();
  }

  async handleConnection(client: MessagingSocket) {
    try {
      const userId = client.data.user.sub;
      client.data.expiryTimer = setTimeout(
        () => client.disconnect(true),
        Math.max(0, Date.parse(client.data.user.accountExpiresAt) - Date.now()),
      );
      await client.join(`user:${userId}`);
      await presenceStore.set(`online:${userId}`, 'true', {
        EX: this.ONLINE_TTL,
      });
      // Keep encrypted records until the recipient confirms successful receipt.
      client.emit(
        'PENDING_MESSAGES',
        await this.messagesService.getPendingMessages(userId),
      );
      await this.checkPreKeys(client, userId);
    } catch {
      client.disconnect(true);
    }
  }

  @SubscribeMessage('HEARTBEAT')
  async handleHeartbeat(@GetUserId() userId: string) {
    await presenceStore.set(`online:${userId}`, 'true', {
      EX: this.ONLINE_TTL,
    });
  }

  @SubscribeMessage('CHANNEL_SYNC')
  async syncChannels(
    @ConnectedSocket() client: MessagingSocket,
    @MessageBody() snapshot: { ticket: string; ids: string[] },
  ) {
    try {
      return await this.channels.sync(client, snapshot);
    } catch {
      return { success: false, error: 'Refresh your channel subscriptions' };
    }
  }

  @SubscribeMessage('GROUP_SEND')
  async sendGroup(@GetUserId() userId: string, @MessageBody() data: GroupSend) {
    try {
      return await this.groups.publish(userId, data, this.server);
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof WsException
            ? error.getError()
            : 'Group message unavailable',
      };
    }
  }

  @SubscribeMessage('GROUP_HISTORY')
  async groupHistory(
    @GetUserId() userId: string,
    @MessageBody() data: { groupId: string; ticket: string; cursor?: string },
  ) {
    try {
      return await this.groups.history(userId, data);
    } catch {
      return { success: false, error: 'Group history unavailable' };
    }
  }

  @SubscribeMessage('CHANNEL_HISTORY')
  async channelHistory(
    @MessageBody() data: { channelId: string; cursor?: string },
  ) {
    try {
      return { success: true, ...(await this.channels.history(data)) };
    } catch {
      return { success: false, error: 'Channel history unavailable' };
    }
  }

  @SubscribeMessage('CHANNEL_PUBLISH')
  async publishChannel(
    @ConnectedSocket() client: MessagingSocket,
    @MessageBody() data: Parameters<ChannelsRealtimeService['publish']>[1],
  ) {
    try {
      return { success: true, post: await this.channels.publish(client, data) };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof WsException
            ? error.getError()
            : 'Broadcast could not be published',
      };
    }
  }

  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      exceptionFactory: () => new WsException('Invalid encrypted message'),
    }),
  )
  @SubscribeMessage('MESSAGE')
  async handleIncomingMessage(
    @MessageBody() data: IncomingMessageDto,
    @GetUserId() userId: string,
  ) {
    if (data.type === MessageType.IMAGE) {
      if (!data.attachmentId || !/^[a-f\d]{24}$/i.test(data.attachmentId))
        throw new WsException('One image is required');
      if (
        !(await this.messagesService.validAttachment(
          data.attachmentId,
          userId,
          data.to,
          data.id,
        ))
      ) {
        throw new WsException('Image unavailable or not owned by this message');
      }
    } else if (data.attachmentId)
      throw new WsException('Attachments require an image message');
    const saved = await this.messagesService.addMessage({
      id: data.id,
      to: data.to,
      from: userId,
      attachmentId: data.attachmentId,
      payload: data.payload,
      type: data.type || 'TEXT',
    });
    this.server.to(`user:${data.to}`).emit('MESSAGE', saved.toObject());
    return {
      success: true,
      deliveryId: String(saved._id),
      createdAt: saved.createdAt,
    };
  }

  @SubscribeMessage('ACK_MESSAGE')
  async acknowledge(
    @MessageBody() messageId: string,
    @GetUserId() userId: string,
  ) {
    if (typeof messageId !== 'string')
      throw new WsException('Invalid message id');
    return this.messagesService.acknowledge(userId, messageId);
  }

  async handleDisconnect(client: MessagingSocket) {
    if (client.data.expiryTimer) clearTimeout(client.data.expiryTimer);
    if (client.data.channelGrantTimer)
      clearTimeout(client.data.channelGrantTimer);
    const userId = client.data.user?.sub;
    if (!userId) return;
    const remaining = await this.server.in(`user:${userId}`).fetchSockets();
    if (!remaining.length) await presenceStore.del(`online:${userId}`);
  }
}
