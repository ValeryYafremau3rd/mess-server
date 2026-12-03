import { SubscribeMessage, MessageBody, WsException } from '@nestjs/websockets';
import { UsePipes, ValidationPipe } from '@nestjs/common';
import { KeyService } from '../keys/key.service';
import { GetUserId } from '../auth/userId.decorator';
import { RegisterKeysDto, UploadPreKeysDto } from '../keys/key.dto';
import { Server, Socket } from 'socket.io';

const keyValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: () => new WsException('Invalid key bundle'),
});

export abstract class SignalGateway {
  abstract server: Server;
  abstract readonly keyService: KeyService;

  @UsePipes(keyValidation)
  @SubscribeMessage('UPLOAD_PREKEYS')
  async handleUploadMorePreKeys(
    @MessageBody() data: UploadPreKeysDto,
    @GetUserId() userId: string,
  ) {
    if (data.userId !== undefined && String(data.userId) !== userId) {
      throw new WsException('Cannot upload keys for another user');
    }
    await this.keyService.appendPreKeys(userId, data.oneTimePreKeys);
    return { success: true, countAdded: data.oneTimePreKeys.length };
  }

  @UsePipes(keyValidation)
  @SubscribeMessage('register_keys')
  async handleRegisterKeys(
    @MessageBody() data: RegisterKeysDto,
    @GetUserId() userId: string,
  ) {
    if (data.userId !== undefined && String(data.userId) !== userId) {
      throw new WsException('Cannot register keys for another user');
    }
    await this.keyService.registerKeys(userId, data.bundle);
    return { success: true };
  }

  @SubscribeMessage('get_bundle')
  async handleGetBundle(@MessageBody() targetUserId: string) {
    if (
      typeof targetUserId !== 'string' ||
      !targetUserId ||
      targetUserId.length > 100
    ) {
      throw new WsException('Invalid recipient');
    }
    const bundle = await this.keyService.getBundleAndPopKey(targetUserId);
    if (!bundle)
      return { error: 'Recipient has not registered encryption keys' };
    if ((await this.keyService.getKeyCount(targetUserId)) < 10) {
      this.server.to(`user:${targetUserId}`).emit('REQUEST_PREKEYS', {
        lastKeyId: await this.keyService.getLastKeyId(targetUserId),
      });
    }
    return {
      registrationId: bundle.registrationId,
      identityKey: bundle.identityKey,
      signedPreKey: bundle.signedPreKey,
      oneTimePreKey: bundle.oneTimePreKeys?.[0] || null,
    };
  }

  protected async checkPreKeys(client: Socket, userId: string) {
    if (!(await this.keyService.hasBundle(userId))) {
      client.emit('REQUEST_REGISTRATION');
    } else if ((await this.keyService.getKeyCount(userId)) < 10) {
      client.emit('REQUEST_PREKEYS', {
        lastKeyId: await this.keyService.getLastKeyId(userId),
      });
    }
  }
}
