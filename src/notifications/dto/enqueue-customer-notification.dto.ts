import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class EnqueueCustomerNotificationDto {
  @IsUUID()
  jobId!: string;

  @IsIn(['MILESTONE_UPDATED', 'POD_UPLOADED', 'POD_VERIFIED'])
  eventType!: 'MILESTONE_UPDATED' | 'POD_UPLOADED' | 'POD_VERIFIED';

  @IsOptional()
  @IsUUID()
  jobMilestoneId?: string;

  @IsOptional()
  @IsUUID()
  proofOfDeliveryId?: string;

  @IsOptional()
  @IsUUID()
  notificationTemplateId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  idempotencyKey!: string;

  @IsOptional()
  @IsObject()
  variables?: Record<string, string | number | boolean | null>;
}
