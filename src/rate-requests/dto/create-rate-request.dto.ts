import { TransportMode } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { RateRequestItemInputDto } from './rate-request-item-input.dto.js';
import { RateRequestRecipientInputDto } from './rate-request-recipient-input.dto.js';

export class CreateRateRequestDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  requestNo!: string;

  @IsUUID()
  enquiryId!: string;

  @IsEnum(TransportMode)
  mode!: TransportMode;

  @IsOptional()
  @IsUUID()
  originPortId?: string;

  @IsOptional()
  @IsUUID()
  destinationPortId?: string;

  @IsOptional()
  @IsDateString()
  dueBy?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  notes?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RateRequestItemInputDto)
  items?: RateRequestItemInputDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RateRequestRecipientInputDto)
  recipients?: RateRequestRecipientInputDto[];
}
