import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { MessagingSocket } from '../messages/realtime.types';

export const GetUserId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext) => {
    const client = ctx.switchToWs().getClient<MessagingSocket>();
    return client.data.user?.sub;
  },
);
