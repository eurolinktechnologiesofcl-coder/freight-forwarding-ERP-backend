import { Module, type OnModuleInit } from '@nestjs/common';
import { ApprovalPolicyService } from './approval-policy.service.js';
import { ApprovalTargetHandlerRegistry } from './approval-target-handler.registry.js';
import { ApprovalWorkflowPolicyService } from './approval-workflow-policy.service.js';
import { ApprovalsController } from './approvals.controller.js';
import { ApprovalsService } from './approvals.service.js';
import { ApBillApprovalTargetHandler } from './handlers/ap-bill-approval.target-handler.js';
import { CostingVersionApprovalTargetHandler } from './handlers/costing-version-approval.target-handler.js';
import { JobCreditHoldApprovalTargetHandler } from './handlers/job-credit-hold-approval.target-handler.js';
import { JournalApprovalTargetHandler } from './handlers/journal-approval.target-handler.js';
import { QuotationVersionApprovalTargetHandler } from './handlers/quotation-version-approval.target-handler.js';

@Module({
  controllers: [ApprovalsController],
  providers: [
    ApprovalsService,
    ApprovalPolicyService,
    ApprovalWorkflowPolicyService,
    ApprovalTargetHandlerRegistry,
    JournalApprovalTargetHandler,
    ApBillApprovalTargetHandler,
    CostingVersionApprovalTargetHandler,
    QuotationVersionApprovalTargetHandler,
    JobCreditHoldApprovalTargetHandler,
  ],
  exports: [
    ApprovalsService,
    ApprovalPolicyService,
    ApprovalWorkflowPolicyService,
    ApprovalTargetHandlerRegistry,
  ],
})
export class ApprovalsModule implements OnModuleInit {
  constructor(
    private readonly registry: ApprovalTargetHandlerRegistry,
    private readonly journalHandler: JournalApprovalTargetHandler,
    private readonly apBillHandler: ApBillApprovalTargetHandler,
    private readonly costingVersionHandler: CostingVersionApprovalTargetHandler,
    private readonly quotationVersionHandler: QuotationVersionApprovalTargetHandler,
    private readonly jobCreditHoldHandler: JobCreditHoldApprovalTargetHandler,
  ) {}

  onModuleInit(): void {
    this.registry.register(this.journalHandler);
    this.registry.register(this.apBillHandler);
    this.registry.register(this.costingVersionHandler);
    this.registry.register(this.quotationVersionHandler);
    this.registry.register(this.jobCreditHoldHandler);
  }
}
