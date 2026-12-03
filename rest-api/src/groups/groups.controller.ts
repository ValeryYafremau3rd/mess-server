import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_AVATAR_BYTES } from '../users/avatar';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { GetUser } from '../common/decorators/get-user.decorator';
import { GroupsService } from './groups.service';

@UseGuards(JwtAuthGuard)
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}
  @Get() list(@GetUser('id') userId: number) {
    return this.groups.list(userId);
  }
  @Post()
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
    }),
  )
  create(
    @GetUser('id') userId: number,
    @Body() body: Parameters<GroupsService['create']>[1],
    @UploadedFile() image?: { buffer: Buffer },
  ) {
    return this.groups.create(userId, body, image?.buffer);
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
    @Body() body: Parameters<GroupsService['create']>[1],
    @UploadedFile() image?: { buffer: Buffer },
  ) {
    return this.groups.update(userId, id, body, image?.buffer);
  }
  @Get(':id') get(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.groups.get(userId, id);
  }
  @Get(':id/grant') grant(
    @GetUser('id') userId: number,
    @GetUser('expiresAt') expiresAt: Date,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.groups.grant(userId, id, expiresAt);
  }
  @Post(':id/members/:userId') invite(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) targetId: number,
  ) {
    return this.groups.invite(userId, id, targetId);
  }
  @Delete(':id/members/me') leave(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.groups.removeMember(userId, id, userId);
  }
  @Delete(':id/members/:userId') removeMember(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) targetId: number,
  ) {
    return this.groups.removeMember(userId, id, targetId);
  }
  @Delete(':id') remove(
    @GetUser('id') userId: number,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.groups.remove(userId, id);
  }
}
