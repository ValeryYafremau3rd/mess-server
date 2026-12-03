import {
  Controller,
  Post,
  Body,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Delete,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_AVATAR_BYTES } from './avatar';
import { UsersService } from './users.service';
import { AuthService } from '../auth/auth.service';
import { GetUser } from '../common/decorators/get-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';

@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly authService: AuthService,
  ) {}

  @Post()
  async create() {
    const user = await this.usersService.create();
    const token = await this.authService.generateToken(user.id, user.expiresAt);
    return {
      user,
      ...token,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('profile')
  getProfile(@GetUser('id') userId: number) {
    return this.usersService.findOne(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('heartbeat')
  async heartbeat(@GetUser('id') userId: number) {
    const user = await this.usersService.heartbeat(userId);
    return {
      user,
      ...(await this.authService.generateToken(user.id, user.expiresAt)),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Patch()
  update(@GetUser('id') userId: number, @Body('name') name: string) {
    return this.usersService.update(userId, name);
  }

  @UseGuards(JwtAuthGuard)
  @Delete()
  remove(@GetUser('id') userId: number) {
    return this.usersService.remove(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  findAll(@GetUser('id') userId: number) {
    return this.usersService.findAll(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('/contacts/:contactId')
  async addContact(
    @GetUser('id') userId: number,
    @Param('contactId', ParseIntPipe) contactId: number,
  ) {
    await this.usersService.addContact(userId, contactId);
    return { message: 'Contact added' };
  }

  @UseGuards(JwtAuthGuard)
  @Delete('/contacts/:contactId')
  async removeContact(
    @GetUser('id') userId: number,
    @Param('contactId', ParseIntPipe) contactId: number,
  ) {
    await this.usersService.removeContact(userId, contactId);
    return { message: 'Contact removed' };
  }

  @UseGuards(JwtAuthGuard)
  @Get('contacts')
  async getMyContacts(@GetUser('id') userId: number) {
    return this.usersService.findContacts(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('avatar')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: MAX_AVATAR_BYTES, files: 1 },
    }),
  )
  uploadAvatar(
    @GetUser('id') userId: number,
    @UploadedFile() image?: { buffer: Buffer },
  ) {
    if (!image?.buffer?.length)
      throw new BadRequestException('Choose an image to upload');
    return this.usersService.setAvatar(userId, image.buffer);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('avatar')
  removeAvatar(@GetUser('id') userId: number) {
    return this.usersService.setAvatar(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':userId/avatar')
  async getAvatar(@Param('userId', ParseIntPipe) userId: number) {
    const user = await this.usersService.findOne(userId);
    return { avatar: user.avatar };
  }

  @UseGuards(JwtAuthGuard)
  @Get(':userId')
  async getUserById(@Param('userId', ParseIntPipe) userId: number) {
    return this.usersService.findOne(userId);
  }
}
