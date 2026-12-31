import { ApPaymentMethod, ArNoteType, DunningFollowUpStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateArInvoiceLineDto {
  @IsOptional()
  @IsUUID()
  chargeCodeId?: string;

  @IsUUID()
  revenueAccountId!: string;

  @IsOptional()
  @IsUUID()
  jobId?: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  description!: string;

  @IsNumberString()
  quantity!: string;

  @IsNumberString()
  unitPrice!: string;

  @IsOptional()
  @IsUUID()
  taxTypeId?: string;

  @IsOptional()
  @IsUUID()
  taxAccountId?: string;
}

export class CreateArInvoiceDto {
  @IsUUID()
  customerId!: string;

  @IsOptional()
  @IsUUID()
  jobId?: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsNumberString()
  exchangeRate?: string;

  @IsDateString()
  invoiceDate!: string;

  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  paymentTermsDays?: number;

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
  @Type(() => CreateArInvoiceLineDto)
  lines!: CreateArInvoiceLineDto[];
}

export class RejectArInvoiceDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class CreateArNoteDto {
  @IsEnum(ArNoteType)
  noteType!: ArNoteType;

  @IsUUID()
  invoiceId!: string;

  @IsDateString()
  noteDate!: string;

  @IsNumberString()
  amount!: string;

  @IsUUID()
  glAccountId!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string;
}

export class CreateArReceiptAllocationDto {
  @IsUUID()
  invoiceId!: string;

  @IsNumberString()
  allocatedAmount!: string;
}

export class CreateArReceiptDto {
  @IsUUID()
  customerId!: string;

  @IsUUID()
  currencyId!: string;

  @IsOptional()
  @IsNumberString()
  exchangeRate?: string;

  @IsDateString()
  receiptDate!: string;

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
  @MaxLength(60)
  manualReceiptNo?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(60)
  checkNumber?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(120)
  bankName?: string;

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
  @Type(() => CreateArReceiptAllocationDto)
  allocations!: CreateArReceiptAllocationDto[];
}

export class CreateFollowUpDto {
  @IsUUID()
  customerId!: string;

  @IsOptional()
  @IsUUID()
  invoiceId?: string;

  @IsDateString()
  followUpDate!: string;

  @IsOptional()
  @IsDateString()
  nextFollowUpDate?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  dunningLevel?: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  channel!: string;

  @IsOptional()
  @IsEnum(DunningFollowUpStatus)
  status?: DunningFollowUpStatus;

  @IsOptional()
  @IsNumberString()
  promisedAmount?: string;

  @IsOptional()
  @IsDateString()
  promisedDate?: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  notes!: string;
}

export class UpdateFollowUpDto {
  @IsOptional()
  @IsEnum(DunningFollowUpStatus)
  status?: DunningFollowUpStatus;

  @IsOptional()
  @IsInt()
  @Min(1)
  dunningLevel?: number;

  @IsOptional()
  @IsDateString()
  nextFollowUpDate?: string;

  @IsOptional()
  @IsNumberString()
  promisedAmount?: string;

  @IsOptional()
  @IsDateString()
  promisedDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}
