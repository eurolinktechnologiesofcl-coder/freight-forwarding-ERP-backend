import { ApPaymentMethod } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateApPaymentAllocationDto {
  @IsUUID()
  billId!: string;

  @IsNumberString()
  allocatedAmount!: string;
}

export class CreateApPaymentDto {
  @IsUUID()
  vendorId!: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsNumberString()
  exchangeRate?: string;

  @IsDateString()
  paymentDate!: string;

  @IsNumberString()
  amount!: string;

  @IsEnum(ApPaymentMethod)
  paymentMethod!: ApPaymentMethod;

  @IsUUID()
  bankGlAccountId!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  referenceNo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateApPaymentAllocationDto)
  allocations!: CreateApPaymentAllocationDto[];
}

export class CreateApPaymentBatchItemDto {
  @IsUUID()
  billId!: string;

  @IsNumberString()
  scheduledAmount!: string;
}

export class CreateApPaymentBatchDto {
  @IsDateString()
  paymentDate!: string;

  @IsEnum(ApPaymentMethod)
  paymentMethod!: ApPaymentMethod;

  @IsUUID()
  bankGlAccountId!: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateApPaymentBatchItemDto)
  items!: CreateApPaymentBatchItemDto[];
}

export class StatementLineInputDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  vendorInvoiceNumber!: string;

  @IsNumber()
  @Min(0)
  amount!: number;

  @IsOptional()
  @IsDateString()
  invoiceDate?: string;
}

export class ReconcileVendorStatementDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => StatementLineInputDto)
  statementLines!: StatementLineInputDto[];
}
