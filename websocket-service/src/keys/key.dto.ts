import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
  IsDefined,
} from 'class-validator';

export class PreKeyDto {
  @IsInt()
  @Min(1)
  id: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  key: string;
}
class SignedPreKeyDto extends PreKeyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  signature: string;
}
class KeyBundleDto {
  @IsInt()
  @Min(0)
  registrationId: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  identityKey: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => SignedPreKeyDto)
  signedPreKey: SignedPreKeyDto;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((key: PreKeyDto) => key.id)
  @ValidateNested({ each: true })
  @Type(() => PreKeyDto)
  oneTimePreKeys: PreKeyDto[];
}
export class UploadPreKeysDto {
  @IsOptional()
  userId?: string | number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique((key: PreKeyDto) => key.id)
  @ValidateNested({ each: true })
  @Type(() => PreKeyDto)
  oneTimePreKeys: PreKeyDto[];
}
export class RegisterKeysDto {
  @IsOptional()
  userId?: string | number;

  @IsDefined()
  @ValidateNested()
  @Type(() => KeyBundleDto)
  bundle: KeyBundleDto;
}
