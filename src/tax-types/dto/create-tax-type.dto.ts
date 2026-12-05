import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { TaxScope } from '@prisma/client';

export class CreateTaxTypeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  name!: string;

  @IsNumberString()
  @IsNotEmpty()
  percentage!: string;

  @IsOptional()
  @IsEnum(TaxScope)
  scope?: TaxScope;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  ledgerAccountId?: string | null;
}
