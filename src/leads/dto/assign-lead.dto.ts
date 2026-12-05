import { IsUUID, ValidateIf } from 'class-validator';

export class AssignLeadDto {
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  assignedToId!: string | null;
}
