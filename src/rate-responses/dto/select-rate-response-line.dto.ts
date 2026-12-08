import { IsUUID, ValidateIf } from 'class-validator';

export class SelectRateResponseLineDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  rateResponseLineId!: string | null;
}
