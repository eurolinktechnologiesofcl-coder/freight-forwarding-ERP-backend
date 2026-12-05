import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import type { EntryNumberAllocationTiming } from '../../approvals/approval-workflow-policy.service.js';

export class UpdateJournalWorkflowPolicyDto {
  @IsOptional()
  @IsBoolean()
  requireApprovalForManualPost?: boolean;

  @IsOptional()
  @IsBoolean()
  requireApprovalForReversal?: boolean;

  @IsOptional()
  @IsBoolean()
  allowCreatorToApprove?: boolean;

  @IsOptional()
  @IsBoolean()
  allowCreatorToPost?: boolean;

  @IsOptional()
  @IsBoolean()
  allowManualFxOverride?: boolean;

  @IsOptional()
  @IsBoolean()
  requireVoidReason?: boolean;

  @IsOptional()
  @IsIn(['ON_POST', 'ON_CREATE'])
  entryNumberAllocationTiming?: EntryNumberAllocationTiming;
}
