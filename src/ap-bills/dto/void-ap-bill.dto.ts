import { IsOptional, IsString, MaxLength } from 'class-validator';

export class VoidApBillDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
