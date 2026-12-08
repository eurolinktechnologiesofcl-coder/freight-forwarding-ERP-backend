import { Transform } from 'class-transformer';
import { IsNotEmpty, IsNumber, IsString, Max, MaxLength, Min } from 'class-validator';

export class UpdateApToleranceDto {
  @IsNumber()
  @Min(0)
  @Max(100)
  percentTolerance!: number;

  @IsNumber()
  @Min(0)
  amountTolerance!: number;
}

export class OverrideApMatchDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}
