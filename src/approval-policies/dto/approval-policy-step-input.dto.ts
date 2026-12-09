import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsUUID, Min } from 'class-validator';

export class ApprovalPolicyStepInputDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  stepOrder!: number;

  @IsUUID()
  roleId!: string;

  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  isRequired?: boolean;
}
