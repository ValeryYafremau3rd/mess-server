import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Group, GroupMember } from './group.entity';
import { User } from '../users/user.entity';
import { conversationProfile } from '../common/conversation-profile';

export const MAX_GROUP_MEMBERS = 20;

@Injectable()
export class GroupsService {
  constructor(
    @InjectRepository(Group) private readonly groups: Repository<Group>,
    @InjectRepository(GroupMember)
    private readonly members: Repository<GroupMember>,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async list(userId: number) {
    const groups = await this.groups
      .createQueryBuilder('g')
      .innerJoinAndSelect('g.owner', 'owner')
      .where('owner.expiresAt > :now', { now: new Date() })
      .andWhere(
        'EXISTS (SELECT 1 FROM group_members m WHERE m."groupId"=g.id AND m."userId"=:userId)',
        { userId },
      )
      .orderBy('g.id', 'DESC')
      .getMany();
    return { items: groups.map((group) => this.view(group, userId)) };
  }
  private view(group: Group, userId: number) {
    return {
      id: String(group.id),
      name: group.name,
      description: group.description,
      logo: group.logo || null,
      ownerId: String(group.ownerId),
      isOwner: group.ownerId === userId,
      version: group.version,
      createdAt: group.createdAt,
      expiresAt: group.owner.expiresAt,
    };
  }
  async get(userId: number, id: number) {
    const group = await this.groups.findOne({
      where: { id },
      relations: { owner: true },
    });
    if (!group || group.owner.expiresAt <= new Date())
      throw new NotFoundException('Group unavailable');
    if (!(await this.members.existsBy({ groupId: id, userId })))
      throw new ForbiddenException('Group members only');
    const rows = await this.members.find({
      where: { groupId: id },
      relations: { user: true },
      order: { userId: 'ASC' },
    });
    return {
      ...this.view(group, userId),
      expiresAt: group.owner.expiresAt.toISOString(),
      members: rows
        .filter((row) => row.user.expiresAt > new Date())
        .map((row) => ({ id: String(row.userId), name: row.user.name })),
    };
  }
  async create(
    userId: number,
    body: Parameters<typeof conversationProfile>[0],
    image?: Buffer,
  ) {
    const profile = await conversationProfile(body, image);
    const group = await this.groups.manager.transaction(async (manager) => {
      const saved = await manager.save(
        Group,
        manager.create(Group, { ...profile, ownerId: userId }),
      );
      await manager.save(GroupMember, { groupId: saved.id, userId });
      return saved;
    });
    return this.get(userId, group.id);
  }
  async update(
    userId: number,
    id: number,
    body: Parameters<typeof conversationProfile>[0],
    image?: Buffer,
  ) {
    const group = await this.get(userId, id);
    if (!group.isOwner)
      throw new ForbiddenException('Only the owner can edit the group');
    await this.groups.update(id, await conversationProfile(body, image, group));
    return this.get(userId, id);
  }
  async removeMember(userId: number, id: number, targetId: number) {
    await this.groups.manager.transaction(async (manager) => {
      const group = await this.lockActiveGroup(manager, id);
      if (userId !== targetId && group.ownerId !== userId)
        throw new ForbiddenException(
          'Only the owner can remove another member',
        );
      if (!(await manager.existsBy(GroupMember, { groupId: id, userId })))
        throw new ForbiddenException('Group members only');
      if (group.ownerId === targetId)
        throw new BadRequestException(
          'The owner must delete the group instead of leaving',
        );
      const removed = await manager.delete(GroupMember, {
        groupId: id,
        userId: targetId,
      });
      if (removed.affected)
        await manager.increment(Group, { id }, 'version', 1);
    });
    return { success: true };
  }
  async invite(userId: number, id: number, targetId: number) {
    await this.groups.manager.transaction(async (manager) => {
      await this.lockActiveGroup(manager, id);
      if (!(await manager.existsBy(GroupMember, { groupId: id, userId })))
        throw new ForbiddenException('Only members can invite');
      const target = await manager.findOneBy(User, { id: targetId });
      if (!target || target.expiresAt <= new Date())
        throw new NotFoundException('Account unavailable');
      if (
        await manager.existsBy(GroupMember, { groupId: id, userId: targetId })
      )
        return;
      const count = await manager
        .createQueryBuilder(GroupMember, 'm')
        .innerJoin('m.user', 'u')
        .where('m."groupId" = :id AND u."expiresAt" > :now', {
          id,
          now: new Date(),
        })
        .getCount();
      if (count >= MAX_GROUP_MEMBERS)
        throw new BadRequestException('Groups support up to 20 members');
      await manager.save(GroupMember, { groupId: id, userId: targetId });
      await manager.increment(Group, { id }, 'version', 1);
    });
    return this.get(userId, id);
  }
  async grant(userId: number, id: number, accountExpiry: Date) {
    const group = await this.get(userId, id);
    const exp = Math.min(
      Math.floor(Date.now() / 1000) + 300,
      Math.floor(accountExpiry.getTime() / 1000),
      Math.floor(Date.parse(group.expiresAt) / 1000),
    );
    const ticket = this.jwt.sign({
      sub: String(userId),
      groupId: group.id,
      version: group.version,
      members: group.members,
      groupExpiresAt: group.expiresAt,
      exp,
      iss: this.config.getOrThrow<string>('ISSUER_ID') + '/group-messages',
      aud: 'group-messages',
    });
    return { ...group, ticket };
  }
  async remove(userId: number, id: number) {
    const group = await this.get(userId, id);
    if (!group.isOwner)
      throw new ForbiddenException('Only the owner can delete the group');
    await this.groups.delete(id);
    return { success: true };
  }
  private async lockActiveGroup(manager: EntityManager, id: number) {
    const group = await manager.findOne(Group, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    const owner = group
      ? await manager.findOneBy(User, { id: group.ownerId })
      : null;
    if (!group || !owner || owner.expiresAt <= new Date())
      throw new NotFoundException('Group unavailable');
    return group;
  }
}
