import { IsDateString, IsOptional, IsUUID } from 'class-validator';

export class PostApBillDto {
  @IsUUID()
  fiscalYearId!: string;

  @IsUUID()
  accountingPeriodId!: string;

  @IsOptional()
  @IsDateString()
  postingDate?: string;
}
