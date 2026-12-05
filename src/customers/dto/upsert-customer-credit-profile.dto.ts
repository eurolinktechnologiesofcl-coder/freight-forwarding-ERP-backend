import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Min,
} from 'class-validator';

export class UpsertCustomerCreditProfileDto {
  @IsUUID()
  currencyId!: string;

  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : value;
    }
    if (typeof value === 'string') {
      return value.trim();
    }
    return value;
  })
  @IsString()
  @Matches(/^\d{1,14}(\.\d{1,4})?$/, {
    message:
      'creditLimit must be a non-negative decimal with up to 14 integer digits and 4 decimal places',
  })
  creditLimit!: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  paymentTermsDays?: number | null;
}
