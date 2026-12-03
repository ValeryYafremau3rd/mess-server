import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';
import { JwtStrategy } from './starategies/jwt.strategy';

describe('account expiry authentication', () => {
  const config = new ConfigService({
    JWT_SECRET: 'test-secret',
    ISSUER_ID: 'test-issuer',
  });
  it('sets token expiry to the fixed account expiry, without renewing its lifetime', async () => {
    const jwt = new JwtService({ secret: 'test-secret' });
    const expiry = new Date(Date.now() + 86400000);
    const token = await new AuthService(jwt, config).generateToken(42, expiry);
    expect(jwt.decode<{ exp: number }>(token.access_token).exp).toBe(
      Math.floor(expiry.getTime() / 1000),
    );
  });
  it('rejects expired or deleted accounts independently of the JWT expiry', async () => {
    const users = { findOneBy: jest.fn().mockResolvedValue(null) };
    const strategy = new JwtStrategy(config, users as any);
    await expect(strategy.validate({ sub: 42 })).rejects.toThrow(
      'Account expired or deleted',
    );
    expect(users.findOneBy).toHaveBeenCalledWith({
      id: 42,
      expiresAt: expect.any(Object) as unknown,
    });
    users.findOneBy.mockResolvedValue({ id: 42, name: 'Active account' });
    expect(await strategy.validate({ sub: 42 })).toMatchObject({
      id: 42,
      name: 'Active account',
    });
  });
});
