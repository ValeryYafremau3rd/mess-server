import { Type } from 'class-transformer';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsInt,
  IsIn,
  Min,
  MaxLength,
  ValidateNested,
  IsDefined,
} from 'class-validator';

export enum MessageType {
  TEXT = 'TEXT',
  IMAGE = 'IMAGE',
  FILE = 'FILE',
}

export class EncryptedPayloadDto {
  @IsIn([1, 3])
  type: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1000000)
  body: string;

  @IsInt()
  @Min(0)
  registrationId: number;
}

export class IncomingMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  id: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  to: string;

  // The authenticated token determines the sender, never this optional field.
  @IsOptional()
  @IsString()
  from?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  attachmentId?: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => EncryptedPayloadDto)
  payload: EncryptedPayloadDto;

  @IsEnum(MessageType)
  @IsOptional()
  type?: MessageType = MessageType.TEXT;
}
