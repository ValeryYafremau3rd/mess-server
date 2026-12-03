import { GroupsService } from './groups.service';
import { GroupMember } from './group.entity';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

describe('group membership', () => {
  function setup() {
    const group = {
      id: 8,
      name: 'Friends',
      description: '',
      logo: null as string | null,
      ownerId: 1,
      version: 2,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 86400000),
      owner: { id: 1, expiresAt: new Date(Date.now() + 86400000) },
    };
    const manager = {
      findOne: jest.fn().mockResolvedValue(group),
      findOneBy: jest.fn((_entity: unknown, { id }: { id: number }) =>
        Promise.resolve({
          id,
          expiresAt: new Date(Date.now() + 86400000),
        }),
      ),
      existsBy: jest.fn((_entity: unknown, { userId }: { userId: number }) =>
        Promise.resolve(userId === 1 || userId === 2),
      ),
      createQueryBuilder: jest.fn(),
      save: jest.fn(),
      increment: jest.fn(),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const count = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(2),
    };
    manager.createQueryBuilder.mockReturnValue(count);
    const groups = {
      findOne: jest.fn().mockResolvedValue(group),
      delete: jest.fn(),
      update: jest.fn((_id: number, profile: Partial<typeof group>) => {
        Object.assign(group, profile);
      }),
      manager: {
        transaction: jest.fn(
          (
            callback: (transactionManager: typeof manager) => Promise<unknown>,
          ) => callback(manager),
        ),
      },
    };
    const members = {
      existsBy: jest.fn().mockResolvedValue(true),
      find: jest.fn().mockResolvedValue([
        {
          userId: 1,
          user: { name: 'Owner', expiresAt: group.owner.expiresAt },
        },
        {
          userId: 2,
          user: { name: 'Member', expiresAt: group.owner.expiresAt },
        },
      ]),
    };
    const jwt = new JwtService({ secret: 'test' });
    return {
      service: new GroupsService(
        groups as any,
        members as any,
        jwt,
        new ConfigService({ ISSUER_ID: 'issuer' }),
      ),
      group,
      manager,
      groups,
      members,
      count,
      jwt,
    };
  }
  it('allows an existing non-owner member to add another account', async () => {
    const { service, manager } = setup();
    await service.invite(2, 8, 3);
    expect(manager.save).toHaveBeenCalledWith(GroupMember, {
      groupId: 8,
      userId: 3,
    });
    expect(manager.increment).toHaveBeenCalled();
  });
  it('rejects outsiders, expired targets and full groups before adding membership', async () => {
    const { service, manager, count } = setup();
    await expect(service.invite(9, 8, 3)).rejects.toThrow(
      'Only members can invite',
    );
    manager.findOneBy.mockImplementation(
      (_entity: unknown, { id }: { id: number }) =>
        Promise.resolve({
          id,
          expiresAt: new Date(id === 3 ? 0 : Date.now() + 86400000),
        }),
    );
    await expect(service.invite(2, 8, 3)).rejects.toThrow(
      'Account unavailable',
    );
    manager.findOneBy.mockResolvedValue({
      id: 3,
      expiresAt: new Date(Date.now() + 86400000),
    });
    count.getCount.mockResolvedValue(20);
    await expect(service.invite(2, 8, 3)).rejects.toThrow('20 members');
    expect(manager.save).not.toHaveBeenCalled();
  });
  it('keeps duplicate invitations idempotent', async () => {
    const { service, manager } = setup();
    await service.invite(1, 8, 2);
    expect(manager.save).not.toHaveBeenCalled();
    expect(manager.increment).not.toHaveBeenCalled();
  });
  it('issues account-bound short-lived membership permissions with a separate issuer', async () => {
    const { service, jwt } = setup();
    const result = await service.grant(2, 8, new Date(Date.now() + 60000));
    const claims = jwt.verify<{
      sub: string;
      members: { id: string }[];
      exp: number;
    }>(result.ticket, {
      issuer: 'issuer/group-messages',
      audience: 'group-messages',
    });
    expect(claims.sub).toBe('2');
    expect(claims.members.map((member) => member.id)).toEqual(['1', '2']);
    expect(claims.exp * 1000).toBeLessThanOrEqual(Date.now() + 60000);
    expect(() => {
      jwt.verify(result.ticket, { issuer: 'issuer' });
    }).toThrow();
  });
  it('protects group details and deletion and rejects invalid names', async () => {
    const { service, members, groups } = setup();
    await expect(service.create(1, { name: 'x' })).rejects.toThrow();
    await expect(service.remove(2, 8)).rejects.toThrow('Only the owner');
    expect(groups.delete).not.toHaveBeenCalled();
    members.existsBy.mockResolvedValue(false);
    await expect(service.get(9, 8)).rejects.toThrow('Group members only');
  });
  it('allows leaving and owner removal, but protects ownership and other members', async () => {
    const { service, manager } = setup();
    await expect(service.removeMember(2, 8, 3)).rejects.toThrow(
      'Only the owner',
    );
    await expect(service.removeMember(1, 8, 1)).rejects.toThrow(
      'owner must delete',
    );
    await expect(service.removeMember(9, 8, 9)).rejects.toThrow(
      'Group members only',
    );
    expect(manager.delete).not.toHaveBeenCalled();
    await service.removeMember(2, 8, 2);
    expect(manager.delete).toHaveBeenCalledWith(GroupMember, {
      groupId: 8,
      userId: 2,
    });
    await service.removeMember(1, 8, 3);
    expect(manager.delete).toHaveBeenLastCalledWith(GroupMember, {
      groupId: 8,
      userId: 3,
    });
    expect(manager.increment).toHaveBeenCalledTimes(2);
    manager.delete.mockResolvedValue({ affected: 0 });
    await service.removeMember(1, 8, 3);
    expect(manager.increment).toHaveBeenCalledTimes(2);
  });
  it('restricts edits to the owner and ignores attempts to change ownership', async () => {
    const { service, groups } = setup();
    await expect(service.update(2, 8, { name: 'Other name' })).rejects.toThrow(
      'Only the owner',
    );
    expect(groups.update).not.toHaveBeenCalled();
    const updated = await service.update(1, 8, {
      name: 'Updated group',
      ownerId: 9,
    });
    expect(updated.name).toBe('Updated group');
    expect(updated.ownerId).toBe('1');
    expect(groups.update).toHaveBeenCalledWith(8, {
      name: 'Updated group',
      description: '',
      logo: null,
    });
  });
  it('keeps old groups until owner deletion and caps grants at owner inactivity expiry', async () => {
    const { service, group, jwt, manager } = setup();
    group.expiresAt = new Date(0);
    group.owner.expiresAt = new Date(Date.now() + 30000);
    const grant = await service.grant(2, 8, new Date(Date.now() + 86400000));
    expect(jwt.decode<{ exp: number }>(grant.ticket).exp).toBe(
      Math.floor(group.owner.expiresAt.getTime() / 1000),
    );
    group.owner.expiresAt = new Date(0);
    manager.findOneBy.mockResolvedValue({ id: 1, expiresAt: new Date(0) });
    await expect(service.get(2, 8)).rejects.toThrow('Group unavailable');
    await expect(
      service.update(1, 8, {
        name: 'Renewed',
        expiresAt: new Date(Date.now() + 86400000),
      }),
    ).rejects.toThrow();
    await expect(service.invite(2, 8, 3)).rejects.toThrow();
    await expect(service.removeMember(2, 8, 2)).rejects.toThrow();
  });
});
