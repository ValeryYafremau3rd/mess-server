import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { User } from '../users/user.entity';

@Entity('channels')
export class Channel {
  @PrimaryGeneratedColumn()
  id: number;
  @Column({ length: 80 })
  name: string;
  @Column({ length: 280, default: '' })
  description: string;
  @Column({ type: 'text', nullable: true })
  logo: string | null;
  @Column()
  ownerId: number;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'ownerId' })
  owner: User;
  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
  @OneToMany(() => ChannelSubscription, (subscription) => subscription.channel)
  subscriptions: ChannelSubscription[];
}

@Entity('channel_subscriptions')
export class ChannelSubscription {
  @PrimaryColumn()
  channelId: number;
  @PrimaryColumn()
  userId: number;
  @ManyToOne(() => Channel, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'channelId' })
  channel: Channel;
  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'userId' })
  user: User;
}
