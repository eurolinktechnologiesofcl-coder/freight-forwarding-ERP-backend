import { IsUUID, ValidateIf } from 'class-validator';

export class AssignEnquiryDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  assignedToId!: string | null;
}
