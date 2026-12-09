import { IsDateString, IsUUID } from 'class-validator';

export class ApBillFxRateQueryDto {
  @IsUUID()
  currencyId!: string;

  @IsDateString()
  invoiceDate!: string;
}
