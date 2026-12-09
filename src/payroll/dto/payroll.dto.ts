import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpsertSalaryStructureDto {
  @IsUUID()
  employeeId!: string;

  @IsDateString()
  effectiveFrom!: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  currencyCode?: string;

  @IsNumberString()
  basicSalary!: string;

  @IsOptional()
  @IsNumberString()
  housingAllowance?: string;

  @IsOptional()
  @IsNumberString()
  transportAllowance?: string;

  @IsOptional()
  @IsNumberString()
  otherAllowances?: string;

  @IsOptional()
  @IsNumberString()
  taxDeduction?: string;

  @IsOptional()
  @IsNumberString()
  otherDeductions?: string;
}

export class CreateSalaryAdvanceDto {
  @IsUUID()
  employeeId!: string;

  @IsDateString()
  advanceDate!: string;

  @IsNumberString()
  amount!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  deductMonth!: number;

  @IsInt()
  @Min(2000)
  @Max(2100)
  deductYear!: number;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class CreateEmployeeLoanDto {
  @IsUUID()
  employeeId!: string;

  @IsDateString()
  loanDate!: string;

  @IsNumberString()
  principalAmount!: string;

  @IsNumberString()
  monthlyInstallment!: string;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class GeneratePayrollRunDto {
  @IsInt()
  @Min(1)
  @Max(12)
  month!: number;

  @IsInt()
  @Min(2000)
  @Max(2100)
  year!: number;
}

export class ReviewPayrollRunDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class PostPayrollGlDto {
  @IsUUID()
  expenseAccountId!: string;

  @IsUUID()
  payableAccountId!: string;

  @IsOptional()
  @IsUUID()
  deductionAccountId?: string;

  @IsOptional()
  @IsDateString()
  postingDate?: string;
}
