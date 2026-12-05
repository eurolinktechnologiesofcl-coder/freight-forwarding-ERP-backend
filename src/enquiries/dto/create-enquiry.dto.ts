import { TransportMode } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateEnquiryDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  enquiryNo!: string;

  @IsEnum(TransportMode)
  mode!: TransportMode;

  @IsUUID()
  customerId!: string;

  @IsOptional()
  @IsUUID()
  originPortId?: string;

  @IsOptional()
  @IsUUID()
  destinationPortId?: string;

  @IsOptional()
  @IsUUID()
  incotermId?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsString()
  cargoDescription?: string;

  @IsOptional()
  @IsUUID()
  assignedToId?: string;
}
