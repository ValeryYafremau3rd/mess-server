import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AuthService } from './auth.service';
import type { MessagingSocket } from '../messages/realtime.types';

@Injectable()
export class WsJwtGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const client = context.switchToWs().getClient<MessagingSocket>();
    const token: unknown = client.handshake.auth?.token;

    if (typeof token !== 'string' || !token) return false;

    const payload = await this.authService.validateToken(token);
    if (!payload) return false;

    client.data.user = payload;
    return true;
  }
}
