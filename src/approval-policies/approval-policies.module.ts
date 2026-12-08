import { Module } from '@nestjs/common';
import { ApprovalPoliciesController } from './approval-policies.controller.js';
import { ApprovalPoliciesService } from './approval-policies.service.js';

@Module({
  controllers: [ApprovalPoliciesController],
  providers: [ApprovalPoliciesService],
  exports: [ApprovalPoliciesService],
})
export class ApprovalPoliciesModule {}
