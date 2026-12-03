import { GroupsMessageService } from './groups-message.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

describe('encrypted group delivery', () => {
  function setup() {
    const messages = {
      findOneAndUpdate: jest.fn(
        (_filter: unknown, update: { $setOnInsert: object }) =>
          Promise.resolve({
            _id: 'stored',
            ...update.$setOnInsert,
          }),
      ),
      find: jest.fn(),
    };
    const jwt = new JwtService({ secret: 'test' });
    const attachments = { findOne: jest.fn() };
    const service = new GroupsMessageService(
      {
        db: {
          collection: (name) =>
            name === 'attachments' ? attachments : messages,
        },
      } as any,
      jwt,
      new ConfigService({ JWT_SECRET: 'test', ISSUER_ID: 'issuer' }),
    );
    const ticket = jwt.sign(
      {
        sub: '1',
        groupId: '8',
        version: 2,
        members: [{ id: '1' }, { id: '2' }, { id: '3' }],
        groupExpiresAt: new Date(Date.now() + 86400000).toISOString(),
        iss: 'issuer/group-messages',
        aud: 'group-messages',
      },
      { expiresIn: 300 },
    );
    const body = {
      groupId: '8',
      id: '01234567-89ab-cdef-0123-456789abcdef',
      version: 2,
      ticket,
      copies: [
        {
          to: '2',
          payload: { type: 3, body: 'encrypted-bob', registrationId: 1 },
        },
        {
          to: '3',
          payload: { type: 1, body: 'encrypted-carol', registrationId: 1 },
        },
      ],
    };
    const emit = jest.fn<
        void,
        [
          string,
          {
            payload: { body: string };
            copies?: unknown;
            type?: string;
            attachmentId?: string;
          },
        ]
      >(),
      server = { to: jest.fn(() => ({ emit })) };
    return { service, messages, body, server, emit, attachments };
  }
  it('stores one atomic encrypted batch, delivers only the recipient copy and fixes expiry at one hour', async () => {
    const { service, messages, body, server, emit } = setup();
    const result = await service.publish('1', body, server as any);
    expect(Date.parse(result.expiresAt) - Date.parse(result.createdAt)).toBe(
      3600000,
    );
    expect(messages.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(server.to.mock.calls).toEqual([['user:2'], ['user:3']]);
    expect(emit.mock.calls[0][1].payload.body).toBe('encrypted-bob');
    expect(emit.mock.calls[0][1].copies).toBeUndefined();
  });
  it('rejects outsiders, missing recipients, duplicate recipients and mismatched versions before storage', async () => {
    const { service, messages, body, server } = setup();
    await expect(service.publish('9', body, server as any)).rejects.toThrow();
    await expect(
      service.publish(
        '1',
        { ...body, copies: body.copies.slice(1) },
        server as any,
      ),
    ).rejects.toThrow();
    await expect(
      service.publish(
        '1',
        { ...body, copies: [body.copies[0], body.copies[0]] },
        server as any,
      ),
    ).rejects.toThrow();
    await expect(
      service.publish('1', { ...body, version: 1 }, server as any),
    ).rejects.toThrow();
    expect(messages.findOneAndUpdate).not.toHaveBeenCalled();
  });
  it('returns only messages encrypted for the requesting member and filters expired records', async () => {
    const { service, messages, body } = setup();
    const query = {
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      toArray: jest.fn().mockResolvedValue([]),
    };
    messages.find.mockReturnValue(query);
    expect(await service.history('1', body)).toEqual({
      success: true,
      items: [],
      nextCursor: null,
    });
    expect(messages.find).toHaveBeenCalledWith({
      groupId: '8',
      'copies.to': '1',
      expiresAt: { $gt: expect.any(Date) as unknown },
    });
    expect(query.sort).toHaveBeenCalledWith({ _id: 1 });
    await expect(
      service.history('1', { ...body, cursor: 'bad' }),
    ).rejects.toThrow();
  });
  it('requires an image belonging to this message, group version and complete recipient snapshot', async () => {
    const { service, messages, body, server, attachments, emit } = setup();
    const withImage = { ...body, attachmentId: '0123456789abcdef01234567' };
    await expect(
      service.publish('1', withImage, server as any),
    ).rejects.toThrow('Group image unavailable');
    expect(messages.findOneAndUpdate).not.toHaveBeenCalled();
    attachments.findOne.mockResolvedValue({
      recipientIds: ['1', '2'],
      expiresAt: new Date(Date.now() + 60000),
    });
    await expect(
      service.publish('1', withImage, server as any),
    ).rejects.toThrow('Group image unavailable');
    attachments.findOne.mockResolvedValue({
      recipientIds: ['1', '2', '3'],
      expiresAt: new Date(Date.now() + 60000),
    });
    await service.publish('1', withImage, server as any);
    expect(emit.mock.calls[0][1]).toMatchObject({
      type: 'IMAGE',
      attachmentId: withImage.attachmentId,
    });
    expect(attachments.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        groupId: '8',
        version: 2,
        ownerId: '1',
        messageId: body.id,
        public: { $ne: true },
      }),
    );
  });
});
