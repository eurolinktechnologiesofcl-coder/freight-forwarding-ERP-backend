import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

const trimOrNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export class CustomerContactInputDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  contactName!: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(100)
  designation?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(50)
  phone?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(30)
  status?: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(20)
  sex?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(30)
  marriageStatus?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(80)
  nationality?: string | null;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class CustomerActivityInputDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  activityCode!: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  @MaxLength(150)
  executive?: string | null;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(40)
  status?: string;

  @IsOptional()
  @Transform(trimOrNull)
  @IsString()
  notes?: string | null;

  @IsOptional()
  @Transform(trimOrNull)
  @IsDateString()
  activityDate?: string | null;
}
