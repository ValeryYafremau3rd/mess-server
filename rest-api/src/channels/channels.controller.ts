import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_AVATAR_BYTES } from '../users/avatar';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { GetUser } from '../common/decorators/get-user.decorator';
import { ChannelsService } from './channels.service';

@UseGuards(JwtAuthGuard)
@Controller('channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}
  @Get('mine')
  mine(@GetUser('id') userId: number, @Query('cursor') cursor?: string) {
    return this.channels.list(userId, cursor);
  }
  @Get('subscriptions')
  subscriptions(
    @GetUser('id') userId: number,
    @GetUser('expiresAt') expiresAt: Date,
  ) {
    return this.channels.subscriptionIds(userId, expiresAt);
  }
  @Post()
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
    }),
  )
  create(
    @GetUser('id') userId: number,
    @Body() body: Parameters<ChannelsService['create']>[1],
    @UploadedFile() image?: { buffer: Buffer },
  ) {
    return this.channels.create(userId, body, image?.buffer);
  }
  @Patch(':id')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
    }),
  )
  update(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
    @Body() body: Parameters<ChannelsService['create']>[1],
    @UploadedFile() image?: { buffer: Buffer },
  ) {
    return this.channels.update(userId, id, body, image?.buffer);
  }
  @Get(':id')
  detail(@GetUser('id') userId: number, @Param('id', ParseIntPipe) id: number) {
    return this.channels.get(userId, id);
  }
  @Post(':id/subscribe')
  subscribe(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.channels.subscribe(userId, id);
  }
  @Delete(':id/subscribe')
  unsubscribe(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.channels.unsubscribe(userId, id);
  }
  @Delete(':id')
  remove(@GetUser('id') userId: number, @Param('id', ParseIntPipe) id: number) {
    return this.channels.remove(userId, id);
  }
}
