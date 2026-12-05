import { IsOptional, IsUUID } from 'class-validator';

export class CreateAgentCoverageDto {
  @IsUUID()
  countryId!: string;

  @IsOptional()
  @IsUUID()
  stateId?: string | null;

  @IsOptional()
  @IsUUID()
  cityId?: string | null;
}
