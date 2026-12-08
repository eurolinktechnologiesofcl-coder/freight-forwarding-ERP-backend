import { IsOptional, IsUUID } from 'class-validator';

export class CreateBookingFromQuotationDto {
  @IsOptional()
  @IsUUID()
  branchId?: string;
}
