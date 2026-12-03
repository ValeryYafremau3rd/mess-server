import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';

describe('WebSocket authentication', () => {
  const jwt = new JwtService({ secret: 'test-secret' });
  const auth = new AuthService(
    jwt,
    new ConfigService({ JWT_SECRET: 'test-secret', ISSUER_ID: 'test-issuer' }),
  );
  const token = (claims = {}, options = {}) =>
    jwt.sign(
      { sub: 42, iss: 'test-issuer', ...claims },
      { expiresIn: 86400, ...options },
    );
  afterEach(() => jest.restoreAllMocks());

  it('verifies signatures and normalizes the user id', async () => {
    expect((await auth.validateToken(token()))?.sub).toBe('42');
    const forged = new JwtService({ secret: 'attacker-secret' }).sign({
      sub: 42,
      iss: 'test-issuer',
    });
    expect(await auth.validateToken(forged)).toBeNull();
  });

  it('rejects expired tokens, wrong issuers, missing subjects and unsigned tokens', async () => {
    expect(await auth.validateToken(token({}, { expiresIn: -1 }))).toBeNull();
    expect(await auth.validateToken(token({ iss: 'other' }))).toBeNull();
    expect(await auth.validateToken(token({ sub: null }))).toBeNull();
    expect(
      await auth.validateToken('eyJhbGciOiJub25lIn0.eyJzdWIiOjQyfQ.'),
    ).toBeNull();
  });
  it('requires an expiry in the signed account token', async () => {
    expect(
      await auth.validateToken(jwt.sign({ sub: 42, iss: 'test-issuer' })),
    ).toBeNull();
  });
});
