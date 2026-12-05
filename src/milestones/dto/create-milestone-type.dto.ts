import { TransportMode } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateMilestoneTypeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  name!: string;

  @IsOptional()
  @IsEnum(TransportMode)
  mode?: TransportMode;

  @IsInt()
  @Min(1)
  defaultSequence!: number;

  @IsOptional()
  @IsBoolean()
  allowMultiple?: boolean;

  @IsOptional()
  @IsBoolean()
  isMandatoryForClosure?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyCustomerByDefault?: boolean;

  @IsOptional()
  @IsUUID()
  notificationTemplateId?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
