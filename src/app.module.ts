import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard.js';
import { PermissionsGuard } from './auth/guards/permissions.guard.js';
import { AccountingConfigModule } from './accounting-config/accounting-config.module.js';
import { AccountingPeriodsModule } from './accounting-periods/accounting-periods.module.js';
import { ApBillsModule } from './ap-bills/ap-bills.module.js';
import { ApPaymentsModule } from './ap-payments/ap-payments.module.js';
import { ArModule } from './ar/ar.module.js';
import { JobCostingModule } from './job-costing/job-costing.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { UsersModule } from './users/users.module.js';
import { ApprovalPoliciesModule } from './approval-policies/approval-policies.module.js';
import { ApprovalsModule } from './approvals/approvals.module.js';
import { AuditLogsModule } from './audit-logs/audit-logs.module.js';
import { BookingsModule } from './bookings/bookings.module.js';
import { CarriersModule } from './carriers/carriers.module.js';
import { CashBookModule } from './cash-book/cash-book.module.js';
import { ChargeCodesModule } from './charge-codes/charge-codes.module.js';
import { ChartOfAccountsModule } from './chart-of-accounts/chart-of-accounts.module.js';
import { ContainerTypesModule } from './container-types/container-types.module.js';
import { CostingsModule } from './costings/costings.module.js';
import { CurrenciesModule } from './currencies/currencies.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { AttendanceLeaveModule } from './attendance-leave/attendance-leave.module.js';
import { EmployeesModule } from './employees/employees.module.js';
import { PayrollModule } from './payroll/payroll.module.js';
import { DatabaseModule } from './database/database.module.js';
import { DocumentChecklistsModule } from './document-checklists/document-checklists.module.js';
import { DocumentTemplatesModule } from './document-templates/document-templates.module.js';
import { DocumentTypesModule } from './document-types/document-types.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { EnquiriesModule } from './enquiries/enquiries.module.js';
import { ExchangeRatesModule } from './exchange-rates/exchange-rates.module.js';
import { FiscalYearsModule } from './fiscal-years/fiscal-years.module.js';
import { GeographyModule } from './geography/geography.module.js';
import { IncotermsModule } from './incoterms/incoterms.module.js';
import { JobOperationsModule } from './job-operations/job-operations.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { JournalsModule } from './journals/journals.module.js';
import { LeadsModule } from './leads/leads.module.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { MilestonesModule } from './milestones/milestones.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { OpeningBalancesModule } from './opening-balances/opening-balances.module.js';
import { OrgStructureModule } from './org-structure/org-structure.module.js';
import { PodModule } from './pod/pod.module.js';
import { PortsModule } from './ports/ports.module.js';
import { QuotationsModule } from './quotations/quotations.module.js';
import { RateRequestsModule } from './rate-requests/rate-requests.module.js';
import { RateResponsesModule } from './rate-responses/rate-responses.module.js';
import { SystemSettingsModule } from './system-settings/system-settings.module.js';
import { TaxTypesModule } from './tax-types/tax-types.module.js';
import { VendorsModule } from './vendors/vendors.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    DatabaseModule,
    AuthModule,
    AccountingConfigModule,
    AccountingPeriodsModule,
    ApBillsModule,
    ApPaymentsModule,
    ArModule,
    JobCostingModule,
    ReportsModule,
    UsersModule,
    EmployeesModule,
    AttendanceLeaveModule,
    PayrollModule,
    ApprovalPoliciesModule,
    ApprovalsModule,
    AuditLogsModule,
    BookingsModule,
    CarriersModule,
    CashBookModule,
    ChargeCodesModule,
    ChartOfAccountsModule,
    ContainerTypesModule,
    CostingsModule,
    CurrenciesModule,
    CustomersModule,
    ExchangeRatesModule,
    FiscalYearsModule,
    GeographyModule,
    IncotermsModule,
    JobOperationsModule,
    JobsModule,
    JournalsModule,
    LeadsModule,
    LedgerModule,
    DocumentsModule,
    DocumentChecklistsModule,
    DocumentTemplatesModule,
    DocumentTypesModule,
    EnquiriesModule,
    MilestonesModule,
    NotificationsModule,
    OpeningBalancesModule,
    OrgStructureModule,
    PodModule,
    PortsModule,
    QuotationsModule,
    RateRequestsModule,
    RateResponsesModule,
    SystemSettingsModule,
    TaxTypesModule,
    VendorsModule,
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'backend',
    }),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
  ],
})
export class AppModule {}
