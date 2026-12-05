import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsNotEmpty,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class ReverseJournalDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reversalReason!: string;

  @IsDateString()
  entryDate!: string;

  @IsUUID()
  fiscalYearId!: string;

  @IsUUID()
  accountingPeriodId!: string;
}
