import { Field, ID, Int, ObjectType } from '@nestjs/graphql';

@ObjectType()
export class PublicChannel {
  @Field(() => ID) id: string;
  @Field() name: string;
  @Field() description: string;
  @Field(() => ID) ownerId: string;
  @Field() ownerName: string;
  @Field(() => Int) subscriberCount: number;
  @Field() expiresAt: Date;
}
@ObjectType()
export class ChannelSearchPage {
  @Field(() => [PublicChannel]) items: PublicChannel[];
  @Field(() => [String], { nullable: true }) nextCursor: string[] | null;
}
