import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsOptional,
  IsUUID,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class RateRequestRecipientInputDto {
  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  vendorId?: string | null;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  agentId?: string | null;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(255)
  recipientEmail!: string;
}
