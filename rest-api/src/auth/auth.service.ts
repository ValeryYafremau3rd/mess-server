import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class AuthService {
  constructor(
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async generateToken(userId: number, expiresAt: Date) {
    const payload = {
      sub: userId,
      iss: this.configService.getOrThrow<string>('ISSUER_ID'),
      exp: Math.floor(expiresAt.getTime() / 1000),
    };
    return {
      access_token: await this.jwtService.signAsync(payload),
    };
  }
}
