import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { ChannelSearchPage } from './channel.model';
import { ChannelSearchService } from './channel-search.service';

@Resolver()
export class ChannelSearchResolver {
  constructor(private readonly search: ChannelSearchService) {}
  @Query(() => ChannelSearchPage)
  searchChannels(
    @Args('name') name: string,
    @Args('limit', { type: () => Int, defaultValue: 50 }) limit: number,
    @Args('cursor', { type: () => [String], nullable: true }) cursor?: string[],
  ) {
    return this.search.search(name, limit, cursor);
  }
}
