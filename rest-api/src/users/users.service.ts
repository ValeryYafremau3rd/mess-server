import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, MoreThan } from 'typeorm';
import { User } from './user.entity';
import { normalizeAvatar } from './avatar';
import { AccountExpiryService } from './account-expiry.service';
import {
  uniqueNamesGenerator,
  adjectives,
  colors,
  animals,
} from 'unique-names-generator';
import { SearchService } from '../search/search.service';

@Injectable()
export class UsersService {
  constructor(
    @InjectRepository(User)
    private usersRepository: Repository<User>,
    private readonly searchService: SearchService,
    private readonly accountExpiry: AccountExpiryService,
  ) {}

  async create(): Promise<User> {
    const createdAt = new Date();
    const newUser = this.usersRepository.create({
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 24 * 60 * 60 * 1000),
      name: uniqueNamesGenerator({
        dictionaries: [adjectives, colors, animals],
        separator: ' ',
        style: 'capital',
      }),
    });
    const user = await this.usersRepository.save(newUser);
    await this.searchService.createUser(user);
    return user;
  }

  async findAll(userId: number): Promise<User[]> {
    return await this.usersRepository
      .createQueryBuilder('user')
      .where('user.id != :userId', { userId })
      .andWhere('user.expiresAt > :now', { now: new Date() })
      .andWhere((qb) => {
        const user_contacts = qb
          .subQuery()
          .select('uc.contactId')
          .from('user_contacts', 'uc')
          .where('uc.userId = :userId')
          .getQuery();
        return 'user.id NOT IN (' + user_contacts + ')';
      })
      .setParameter('userId', userId)
      .getMany();
  }

  async findOne(id: number): Promise<User> {
    const user = await this.usersRepository.findOneBy({
      id,
      expiresAt: MoreThan(new Date()),
    });
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  async heartbeat(id: number): Promise<User> {
    // A short lease covers a lost connection or a client that cannot send an offline event.
    const expiresAt = new Date(Date.now() + 86400000 + 60000);
    await this.usersRepository.update(
      { id, expiresAt: MoreThan(new Date()) },
      { expiresAt },
    );
    const user = await this.findOne(id);
    await this.searchService.updateUser(user);
    return user;
  }

  async update(id: number, name: string): Promise<User> {
    const user = await this.findOne(id);
    user.name = name;
    const saved = await this.usersRepository.save(user);
    await this.searchService.updateUser(user);
    return saved;
  }

  async remove(id: number): Promise<void> {
    await this.findOne(id);
    await this.accountExpiry.remove(id);
  }

  async setAvatar(id: number, image?: Buffer): Promise<User> {
    await this.findOne(id);
    const avatar = image ? await normalizeAvatar(image) : null;
    await this.usersRepository.update(id, { avatar });
    return this.findOne(id);
  }

  async addContact(userId: number, contactId: number): Promise<void> {
    await this.usersRepository
      .createQueryBuilder()
      .relation(User, 'contacts')
      .of(userId)
      .add(contactId);
  }

  async removeContact(userId: number, contactId: number): Promise<void> {
    await this.usersRepository
      .createQueryBuilder()
      .relation(User, 'contacts')
      .of(userId)
      .remove(contactId);
  }

  async findContacts(userId: number): Promise<User[]> {
    const user = await this.usersRepository.findOne({
      where: { id: userId },
      relations: ['contacts'],
    });

    if (!user) throw new NotFoundException('User not found');

    return (user.contacts || []).filter(
      (contact) => contact.expiresAt > new Date(),
    );
  }
}
