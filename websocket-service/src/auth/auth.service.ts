import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { AccountClaims } from '../messages/realtime.types';

@Injectable()
export class AuthService {
  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async validateToken(token: string) {
    try {
      if (!token) return null;
      const payload = await this.jwt.verifyAsync<AccountClaims>(token, {
        secret: this.config.getOrThrow<string>('JWT_SECRET'),
        algorithms: ['HS256'],
        issuer: this.config.getOrThrow<string>('ISSUER_ID'),
      });
      if (
        !['string', 'number'].includes(typeof payload.sub) ||
        !String(payload.sub)
      )
        return null;
      if (!Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now())
        return null;
      return {
        ...payload,
        sub: String(payload.sub),
        accountExpiresAt: new Date(payload.exp * 1000).toISOString(),
      };
    } catch {
      return null;
    }
  }
}
