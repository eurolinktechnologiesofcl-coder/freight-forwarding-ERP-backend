import { TransportMode } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateEnquiryDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  enquiryNo!: string;

  @IsOptional()
  @IsEnum(TransportMode)
  mode?: TransportMode;

  @ValidateIf(
    (o: CreateEnquiryDto) =>
      !o.leadId || (o.customerId !== undefined && o.customerId !== null),
  )
  @IsUUID()
  customerId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  leadId?: string | null;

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
