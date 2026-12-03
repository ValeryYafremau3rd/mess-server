import { Module } from '@nestjs/common';
import { ChannelSearchResolver } from './channel-search.resolver';
import { ChannelSearchService } from './channel-search.service';

@Module({ providers: [ChannelSearchResolver, ChannelSearchService] })
export class ChannelsModule {}
