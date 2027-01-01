import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface RoleSeed {
  name: string;
  description: string;
}

interface PermissionSeed {
  name: string;
  description: string;
}

const ROLES: RoleSeed[] = [
  {
    name: 'System Administrator',
    description:
      'Manages system configuration, user accounts, role assignments, and audit logs.',
  },
  {
    name: 'Sales / Customer Service',
    description:
      'Manages customer accounts, inquiries, quotations, and customer communications.',
  },
  {
    name: 'Operations Executive',
    description:
      'Manages freight forwarding jobs, shipments, milestones, and operational documents.',
  },
  {
    name: 'Approver (Manager)',
    description:
      'Reviews and approves operational quotations, bills, invoices, and payroll runs.',
  },
  {
    name: 'Accountant',
    description:
      'Maintains general ledger entries, journal postings, reconciliations, and financial reports.',
  },
  {
    name: 'HR / Payroll Officer',
    description:
      'Manages employee records and prepares payroll runs and payroll documentation.',
  },
];

const PERMISSIONS: PermissionSeed[] = [
  // 1. Users, RBAC & System Administration
  { name: 'users.create', description: 'Create user accounts' },
  { name: 'users.read', description: 'View user accounts' },
  { name: 'users.update', description: 'Update user accounts' },
  { name: 'users.deactivate', description: 'Deactivate or reactivate user accounts' },
  { name: 'roles.read', description: 'View roles and role assignments' },
  { name: 'roles.assign', description: 'Assign or revoke user roles and role permissions' },
  { name: 'permissions.read', description: 'View system permission catalogue' },
  { name: 'audit_logs.read', description: 'View system audit logs' },
  { name: 'settings.read', description: 'View system configuration settings' },
  { name: 'settings.update', description: 'Update system configuration settings' },

  // 2. Master Data, Carriers, Tax, Currencies & Exchange Rates
  { name: 'master_data.create', description: 'Create master data records (ports, incoterms, container types, charge codes)' },
  { name: 'master_data.read', description: 'View master data records' },
  { name: 'master_data.update', description: 'Update master data records' },
  { name: 'master_data.deactivate', description: 'Deactivate or archive master data records' },
  { name: 'carriers.create', description: 'Create shipping line, airline, and transport carrier records' },
  { name: 'carriers.read', description: 'View carrier master records' },
  { name: 'carriers.update', description: 'Update carrier master records' },
  { name: 'carriers.deactivate', description: 'Deactivate carrier records while preserving shipment history' },
  { name: 'taxes.create', description: 'Create tax codes and tax rules' },
  { name: 'taxes.read', description: 'View tax codes and tax rules' },
  { name: 'taxes.update', description: 'Update tax codes and tax rules' },
  { name: 'taxes.deactivate', description: 'Deactivate tax codes without deleting historical references' },
  { name: 'currencies.create', description: 'Create supported currencies' },
  { name: 'currencies.read', description: 'View supported currencies' },
  { name: 'currencies.update', description: 'Update currency settings' },
  { name: 'currencies.deactivate', description: 'Deactivate currencies without breaking historical transactions' },
  { name: 'exchange_rates.create', description: 'Create currency exchange rates' },
  { name: 'exchange_rates.read', description: 'View currency exchange rates' },
  { name: 'exchange_rates.update', description: 'Update currency exchange rates' },

  // 3. Agent & Agent Coverage Management
  { name: 'agents.create', description: 'Create partner agent records' },
  { name: 'agents.read', description: 'View partner agent records' },
  { name: 'agents.update', description: 'Update partner agent records' },
  { name: 'agents.deactivate', description: 'Deactivate partner agent records' },
  { name: 'agents.delete', description: 'Delete unused draft agent records' },
  { name: 'agent_coverage.create', description: 'Create agent port/lane coverage rules' },
  { name: 'agent_coverage.read', description: 'View agent port/lane coverage rules' },
  { name: 'agent_coverage.update', description: 'Update agent port/lane coverage rules' },
  { name: 'agent_coverage.delete', description: 'Remove agent port/lane coverage rules' },

  // 4. Leads, Email Enquiry Matching, Sales Enquiries & Rate Requests
  { name: 'leads.create', description: 'Create sales leads' },
  { name: 'leads.read', description: 'View sales leads' },
  { name: 'leads.update', description: 'Update sales leads' },
  { name: 'leads.assign', description: 'Assign leads to sales executives' },
  { name: 'leads.convert', description: 'Convert qualified leads into customers or enquiries' },
  { name: 'leads.archive', description: 'Archive closed or disqualified leads' },
  { name: 'email_enquiries.read', description: 'View incoming email enquiries' },
  { name: 'email_enquiries.match', description: 'Match incoming emails to leads, enquiries, or jobs' },
  { name: 'email_enquiries.ignore', description: 'Mark irrelevant incoming emails as ignored' },
  { name: 'enquiries.create', description: 'Create sales enquiries' },
  { name: 'enquiries.read', description: 'View sales enquiries' },
  { name: 'enquiries.update', description: 'Update sales enquiries' },
  { name: 'enquiries.assign', description: 'Assign sales enquiries to team members' },
  { name: 'enquiries.cancel', description: 'Cancel sales enquiries' },
  { name: 'rate_requests.create', description: 'Create vendor/agent rate requests' },
  { name: 'rate_requests.read', description: 'View vendor/agent rate requests' },
  { name: 'rate_requests.update', description: 'Update vendor/agent rate requests' },
  { name: 'rate_requests.send', description: 'Send rate requests to vendors or agents' },
  { name: 'rate_requests.cancel', description: 'Cancel open rate requests' },

  // 5. Customers, Credit Control, Costing, Quotations & Approvals
  { name: 'customers.create', description: 'Create customer records' },
  { name: 'customers.read', description: 'View customer records' },
  { name: 'customers.update', description: 'Update customer records' },
  { name: 'customers.deactivate', description: 'Deactivate customer accounts while preserving history' },
  { name: 'customers.delete', description: 'Delete unused draft customer records' },
  { name: 'customer_credit.read', description: 'View customer credit limits, exposure, and hold status' },
  { name: 'customer_credit.check', description: 'Run customer credit checks before booking or invoicing' },
  { name: 'customer_credit.limit_update', description: 'Update customer credit limits' },
  { name: 'customer_credit.hold', description: 'Place a customer account on credit hold' },
  { name: 'customer_credit.release', description: 'Release or override a customer credit hold' },
  { name: 'costings.create', description: 'Create quotation/shipment costings' },
  { name: 'costings.read', description: 'View quotation/shipment costings' },
  { name: 'costings.update', description: 'Update quotation/shipment costings' },
  { name: 'costings.approve', description: 'Approve costings for quotation release' },
  { name: 'costings.reject', description: 'Reject costings requiring revision' },
  { name: 'quotations.create', description: 'Create freight quotations' },
  { name: 'quotations.read', description: 'View freight quotations' },
  { name: 'quotations.update', description: 'Update freight quotations' },
  { name: 'quotations.delete', description: 'Delete draft freight quotations' },
  { name: 'quotations.approve', description: 'Approve freight quotations' },
  { name: 'quotations.reject', description: 'Reject freight quotations' },
  { name: 'quotations.send', description: 'Send approved quotations to customers' },
  { name: 'quotations.cancel', description: 'Cancel issued freight quotations' },
  { name: 'approvals.read', description: 'View pending approval requests' },
  { name: 'approvals.approve', description: 'Approve pending workflow requests' },
  { name: 'approvals.reject', description: 'Reject pending workflow requests' },
  { name: 'approval_rules.create', description: 'Create workflow approval rules and threshold limits' },
  { name: 'approval_rules.read', description: 'View workflow approval rules and threshold limits' },
  { name: 'approval_rules.update', description: 'Update workflow approval rules and threshold limits' },
  { name: 'approval_rules.deactivate', description: 'Deactivate workflow approval rules' },

  // 6. Bookings, Jobs, Pickup, Transport & Shipment Milestones
  { name: 'bookings.create', description: 'Create carrier/customer bookings' },
  { name: 'bookings.read', description: 'View bookings' },
  { name: 'bookings.update', description: 'Update booking details' },
  { name: 'bookings.confirm', description: 'Confirm bookings with carriers/customers' },
  { name: 'bookings.cancel', description: 'Cancel bookings' },
  { name: 'jobs.create', description: 'Create freight forwarding jobs' },
  { name: 'jobs.read', description: 'View freight forwarding jobs' },
  { name: 'jobs.update', description: 'Update freight forwarding jobs' },
  { name: 'jobs.assign', description: 'Assign operations executives to jobs' },
  { name: 'jobs.delete', description: 'Delete unused draft jobs' },
  { name: 'jobs.cancel', description: 'Cancel active freight forwarding jobs' },
  { name: 'jobs.close', description: 'Close completed freight forwarding jobs' },
  { name: 'jobs.reopen', description: 'Reopen closed freight forwarding jobs' },
  { name: 'job_budget.read', description: 'View job budget and planned vendor cost lines' },
  { name: 'job_budget.create', description: 'Create job budget and planned vendor cost lines' },
  { name: 'job_budget.update', description: 'Update job budget and planned vendor cost lines' },
  { name: 'job_budget.delete', description: 'Delete unallocated job budget lines' },
  { name: 'job_budget.approve', description: 'Approve job budget and planned vendor cost lines' },
  { name: 'pickups.create', description: 'Schedule cargo pickups' },
  { name: 'pickups.read', description: 'View cargo pickup schedules' },
  { name: 'pickups.update', description: 'Update cargo pickup status and details' },
  { name: 'pickups.cancel', description: 'Cancel scheduled cargo pickups' },
  { name: 'transport.create', description: 'Create inland transport orders' },
  { name: 'transport.read', description: 'View inland transport orders' },
  { name: 'transport.update', description: 'Update inland transport orders' },
  { name: 'transport.cancel', description: 'Cancel inland transport orders' },
  { name: 'shipments.create', description: 'Create shipment records' },
  { name: 'shipments.read', description: 'View shipment records and milestones' },
  { name: 'shipments.update', description: 'Update shipment records and milestones' },
  { name: 'shipments.delete', description: 'Delete draft shipment records' },
  { name: 'milestones.create', description: 'Record new shipment milestones' },
  { name: 'milestones.read', description: 'View shipment milestone timelines' },
  { name: 'milestones.update', description: 'Update shipment milestone statuses and timestamps' },
  { name: 'milestones.cancel', description: 'Cancel shipment milestones with a recorded reason' },
  { name: 'milestone_types.manage', description: 'Manage configurable shipment milestone types' },

  // 7. Documents, Document Versions, POD & Customer Notifications
  { name: 'documents.upload', description: 'Upload shipment and job documents' },
  { name: 'documents.read', description: 'View and download shipment documents' },
  { name: 'documents.version_create', description: 'Upload new versions of existing documents' },
  { name: 'documents.version_read', description: 'View document version history' },
  { name: 'documents.verify', description: 'Verify uploaded shipment document versions' },
  { name: 'documents.reject', description: 'Reject uploaded shipment document versions with a reason' },
  { name: 'documents.archive', description: 'Archive superseded or obsolete documents' },
  { name: 'documents.delete', description: 'Delete draft or erroneous documents' },
  { name: 'document_checklists.manage', description: 'Manage mandatory document checklist rules' },
  { name: 'document_checklists.waive_request', description: 'Request waivers for job document checklist items' },
  { name: 'document_checklists.waive_approve', description: 'Approve job document checklist waiver requests' },
  { name: 'document_checklists.waive_reject', description: 'Reject job document checklist waiver requests' },
  { name: 'pod.upload', description: 'Upload Proof of Delivery (POD) documents' },
  { name: 'pod.read', description: 'View Proof of Delivery (POD) records' },
  { name: 'pod.verify', description: 'Verify and confirm Proof of Delivery (POD)' },
  { name: 'pod.reject', description: 'Reject Proof of Delivery (POD) records with a reason' },
  { name: 'notifications.read', description: 'View customer notification logs and statuses' },
  { name: 'notifications.send', description: 'Send customer shipment/invoice notifications' },
  { name: 'notifications.retry', description: 'Retry failed customer notifications' },
  { name: 'notifications.templates_manage', description: 'Manage customer notification templates' },

  // 8. Vendors & Accounts Payable (AP)
  { name: 'vendors.create', description: 'Create vendor records' },
  { name: 'vendors.read', description: 'View vendor records' },
  { name: 'vendors.update', description: 'Update vendor records' },
  { name: 'vendors.deactivate', description: 'Deactivate vendor accounts while preserving history' },
  { name: 'vendors.delete', description: 'Delete unused draft vendor records' },
  { name: 'ap_bills.create', description: 'Create vendor bills' },
  { name: 'ap_bills.read', description: 'View vendor bills' },
  { name: 'ap_bills.update', description: 'Update draft vendor bills' },
  { name: 'ap_bills.submit', description: 'Submit draft vendor bills for approval' },
  { name: 'ap_bills.approve', description: 'Approve vendor bills for payment' },
  { name: 'ap_bills.reject', description: 'Reject vendor bills' },
  { name: 'ap_bills.post', description: 'Post approved vendor bills to the General Ledger' },
  { name: 'ap_bills.cancel', description: 'Cancel unposted vendor bills' },
  { name: 'ap_bills.reverse', description: 'Reverse posted vendor bills via credit/reversal entry' },
  { name: 'ap_bills.override_fx', description: 'Override automatic FX rate on vendor bills with mandatory reason' },
  { name: 'ap_payments.create', description: 'Record vendor payments' },
  { name: 'ap_payments.read', description: 'View vendor payments' },
  { name: 'ap_payments.approve', description: 'Approve vendor payment runs' },
  { name: 'ap_payments.process', description: 'Process approved vendor payments' },
  { name: 'ap_payments.cancel', description: 'Cancel unposted vendor payments' },
  { name: 'ap_payments.reverse', description: 'Reverse posted vendor payments' },

  // 9. Billing, Accounts Receivable (AR) & Collections
  { name: 'ar_invoices.create', description: 'Create customer invoices' },
  { name: 'ar_invoices.read', description: 'View customer invoices' },
  { name: 'ar_invoices.update', description: 'Update draft customer invoices' },
  { name: 'ar_invoices.approve', description: 'Approve customer invoices' },
  { name: 'ar_invoices.reject', description: 'Reject customer invoices' },
  { name: 'ar_invoices.send', description: 'Send approved invoices to customers' },
  { name: 'ar_invoices.cancel', description: 'Cancel unposted customer invoices' },
  { name: 'ar_invoices.reverse', description: 'Reverse posted customer invoices via credit note' },
  { name: 'ar_receipts.create', description: 'Record customer payment receipts' },
  { name: 'ar_receipts.read', description: 'View customer payment receipts' },
  { name: 'ar_receipts.allocate', description: 'Allocate customer receipts to open invoices' },
  { name: 'ar_receipts.reverse', description: 'Reverse posted customer receipts' },
  { name: 'collections.read', description: 'View overdue receivables and aging' },
  { name: 'collections.update', description: 'Log collection notes and follow-ups' },
  { name: 'collections.assign', description: 'Assign overdue accounts to collections officers' },
  { name: 'collections.escalate', description: 'Escalate overdue collection cases' },
  { name: 'collections.close', description: 'Close resolved collection cases' },

  // 10. Job Costing, Accruals, General Ledger, Bank Reconciliation & Reports
  { name: 'job_costing.read', description: 'View job profitability, estimated vs actual costs' },
  { name: 'job_costing.update', description: 'Update job cost allocations' },
  { name: 'job_costing.finalize', description: 'Finalize job costing before financial closure' },
  { name: 'accruals.create', description: 'Create job cost or revenue accruals' },
  { name: 'accruals.read', description: 'View job accruals' },
  { name: 'accruals.reverse', description: 'Reverse posted accruals' },
  { name: 'chart_of_accounts.create', description: 'Create chart of accounts entries' },
  { name: 'chart_of_accounts.read', description: 'View chart of accounts' },
  { name: 'chart_of_accounts.update', description: 'Update chart of accounts entries' },
  { name: 'chart_of_accounts.deactivate', description: 'Deactivate unused accounts in the chart of accounts' },
  { name: 'accounting_config.read', description: 'View accounting configuration and posting rules' },
  { name: 'accounting_config.update', description: 'Update accounting configuration and posting rules' },
  { name: 'ledger.read', description: 'View general ledger accounts and balances' },
  { name: 'journals.create', description: 'Create journal entries' },
  { name: 'journals.read', description: 'View journal entries' },
  { name: 'journals.update', description: 'Update draft journal entries' },
  { name: 'journals.submit', description: 'Submit draft journal entries for approval' },
  { name: 'journals.post', description: 'Post journal entries to the general ledger' },
  { name: 'journals.reverse', description: 'Reverse posted journal entries' },
  { name: 'journals.void', description: 'Void draft or pending journal entries' },
  { name: 'fiscal_years.create', description: 'Create fiscal years' },
  { name: 'fiscal_years.read', description: 'View fiscal years' },
  { name: 'fiscal_years.update', description: 'Update fiscal years' },
  { name: 'periods.create', description: 'Create accounting periods' },
  { name: 'periods.read', description: 'View accounting periods' },
  { name: 'periods.update', description: 'Update accounting periods' },
  { name: 'periods.close', description: 'Close accounting periods' },
  { name: 'periods.reopen', description: 'Reopen closed accounting periods' },
  { name: 'bank_accounts.create', description: 'Create company bank account records' },
  { name: 'bank_accounts.read', description: 'View company bank accounts' },
  { name: 'bank_accounts.update', description: 'Update company bank account details' },
  { name: 'bank_accounts.deactivate', description: 'Deactivate bank accounts without losing history' },
  { name: 'bank_reconciliation.create', description: 'Create bank reconciliation statements' },
  { name: 'bank_reconciliation.read', description: 'View bank reconciliation statements' },
  { name: 'bank_reconciliation.process', description: 'Match and process bank reconciliation lines' },
  { name: 'bank_reconciliation.approve', description: 'Approve completed bank reconciliations' },
  { name: 'reports.read', description: 'View financial and operational reports' },
  { name: 'reports.export', description: 'Export financial and operational reports' },
  { name: 'dashboards.read', description: 'View role-appropriate ERP dashboards' },
  { name: 'dashboards.finance_read', description: 'View finance and cashflow dashboards' },
  { name: 'dashboards.operations_read', description: 'View operations and shipment KPI dashboards' },
  { name: 'dashboards.sales_read', description: 'View sales pipeline and conversion dashboards' },

  // 11. HR & Payroll
  { name: 'employees.create', description: 'Create employee records' },
  { name: 'employees.read', description: 'View employee records' },
  { name: 'employees.update', description: 'Update employee records' },
  { name: 'employees.deactivate', description: 'Deactivate separated employees while preserving history' },
  { name: 'payroll.create', description: 'Create payroll runs' },
  { name: 'payroll.read', description: 'View payroll runs and payslips' },
  { name: 'payroll.process', description: 'Process payroll calculations' },
  { name: 'payroll.approve', description: 'Approve payroll runs for disbursement' },
  { name: 'payroll.reject', description: 'Reject payroll runs requiring correction' },
  { name: 'payroll.cancel', description: 'Cancel unapproved payroll runs' },
  { name: 'payroll.export', description: 'Export payroll reports and bank files' },
  { name: 'payroll_config.read', description: 'View payroll configuration, salary components, and deductions' },
  { name: 'payroll_config.update', description: 'Update payroll configuration, salary components, and deductions' },
  { name: 'payroll_periods.create', description: 'Create payroll periods' },
  { name: 'payroll_periods.read', description: 'View payroll periods' },
  { name: 'payroll_periods.close', description: 'Close finalized payroll periods' },
  { name: 'payroll_periods.reopen', description: 'Reopen closed payroll periods' },
];

const ROLE_PERMISSION_MATRIX: Record<string, string[]> = {
  'System Administrator': [
    'users.create',
    'users.read',
    'users.update',
    'users.deactivate',
    'roles.read',
    'roles.assign',
    'permissions.read',
    'audit_logs.read',
    'approvals.read',
    'approvals.approve',
    'approvals.reject',
    'settings.read',
    'settings.update',
    'master_data.create',
    'master_data.read',
    'master_data.update',
    'master_data.deactivate',
    'currencies.create',
    'currencies.read',
    'currencies.update',
    'currencies.deactivate',
    'carriers.read',
    'taxes.read',
    'exchange_rates.read',
    'agents.read',
    'agent_coverage.read',
    'notifications.read',
    'notifications.templates_manage',
    'document_checklists.manage',
    'milestone_types.manage',
    'fiscal_years.create',
    'fiscal_years.read',
    'fiscal_years.update',
    'periods.create',
    'periods.read',
    'periods.update',
    'dashboards.read',
  ],
  'Sales / Customer Service': [
    'master_data.read',
    'carriers.read',
    'currencies.read',
    'exchange_rates.read',
    'taxes.read',
    'agents.read',
    'agent_coverage.read',
    'leads.create',
    'leads.read',
    'leads.update',
    'leads.assign',
    'leads.convert',
    'leads.archive',
    'email_enquiries.read',
    'email_enquiries.match',
    'email_enquiries.ignore',
    'enquiries.create',
    'enquiries.read',
    'enquiries.update',
    'enquiries.assign',
    'enquiries.cancel',
    'rate_requests.create',
    'rate_requests.read',
    'rate_requests.update',
    'rate_requests.send',
    'rate_requests.cancel',
    'customers.create',
    'customers.read',
    'customers.update',
    'customers.deactivate',
    'customer_credit.read',
    'customer_credit.check',
    'costings.create',
    'costings.read',
    'costings.update',
    'quotations.create',
    'quotations.read',
    'quotations.update',
    'quotations.send',
    'quotations.cancel',
    'bookings.create',
    'bookings.read',
    'bookings.update',
    'jobs.read',
    'shipments.read',
    'milestones.read',
    'documents.read',
    'pod.read',
    'notifications.read',
    'notifications.send',
    'notifications.retry',
    'ar_invoices.read',
    'dashboards.read',
    'dashboards.sales_read',
    'reports.read',
  ],
  'Operations Executive': [
    'master_data.read',
    'carriers.create',
    'carriers.read',
    'carriers.update',
    'carriers.deactivate',
    'currencies.read',
    'exchange_rates.read',
    'taxes.read',
    'agents.create',
    'agents.read',
    'agents.update',
    'agents.deactivate',
    'agent_coverage.create',
    'agent_coverage.read',
    'agent_coverage.update',
    'enquiries.read',
    'rate_requests.create',
    'rate_requests.read',
    'rate_requests.update',
    'rate_requests.send',
    'rate_requests.cancel',
    'customers.read',
    'customer_credit.read',
    'customer_credit.check',
    'costings.create',
    'costings.read',
    'costings.update',
    'quotations.read',
    'bookings.create',
    'bookings.read',
    'bookings.update',
    'bookings.confirm',
    'bookings.cancel',
    'jobs.create',
    'jobs.read',
    'jobs.update',
    'jobs.assign',
    'jobs.cancel',
    'jobs.close',
    'pickups.create',
    'pickups.read',
    'pickups.update',
    'pickups.cancel',
    'transport.create',
    'transport.read',
    'transport.update',
    'transport.cancel',
    'shipments.create',
    'shipments.read',
    'shipments.update',
    'milestones.create',
    'milestones.read',
    'milestones.update',
    'milestones.cancel',
    'documents.upload',
    'documents.read',
    'documents.version_create',
    'documents.version_read',
    'documents.verify',
    'documents.reject',
    'documents.archive',
    'document_checklists.waive_request',
    'pod.upload',
    'pod.read',
    'pod.verify',
    'pod.reject',
    'notifications.read',
    'notifications.send',
    'notifications.retry',
    'vendors.read',
    'job_costing.read',
    'job_costing.update',
    'dashboards.read',
    'dashboards.operations_read',
    'reports.read',
  ],
  'Approver (Manager)': [
    'master_data.read',
    'carriers.read',
    'agents.read',
    'agent_coverage.read',
    'currencies.read',
    'exchange_rates.read',
    'taxes.read',
    'leads.read',
    'enquiries.read',
    'rate_requests.read',
    'customers.read',
    'customer_credit.read',
    'costings.read',
    'quotations.read',
    'bookings.read',
    'jobs.read',
    'shipments.read',
    'documents.read',
    'pod.read',
    'vendors.read',
    'ap_bills.read',
    'ap_payments.read',
    'ar_invoices.read',
    'ar_receipts.read',
    'collections.read',
    'job_costing.read',
    'payroll.read',
    'costings.approve',
    'costings.reject',
    'quotations.approve',
    'quotations.reject',
    'approvals.read',
    'approvals.approve',
    'approvals.reject',
    'document_checklists.waive_approve',
    'document_checklists.waive_reject',
    'ap_bills.approve',
    'ap_bills.reject',
    'ap_payments.approve',
    'ar_invoices.approve',
    'ar_invoices.reject',
    'payroll.approve',
    'payroll.reject',
    'dashboards.read',
    'dashboards.operations_read',
    'dashboards.sales_read',
    'reports.read',
  ],
  Accountant: [
    'master_data.read',
    'taxes.read',
    'currencies.read',
    'exchange_rates.create',
    'exchange_rates.read',
    'exchange_rates.update',
    'chart_of_accounts.read',
    'accounting_config.read',
    'customers.read',
    'vendors.read',
    'jobs.read',
    'shipments.read',
    'documents.read',
    'ap_bills.read',
    'ap_payments.read',
    'ar_invoices.read',
    'ar_receipts.read',
    'collections.read',
    'job_costing.read',
    'job_costing.update',
    'job_budget.read',
    'job_budget.create',
    'job_budget.update',
    'job_budget.delete',
    'job_budget.approve',
    'accruals.create',
    'accruals.read',
    'ledger.read',
    'journals.create',
    'journals.read',
    'fiscal_years.read',
    'periods.read',
    'bank_accounts.read',
    'bank_reconciliation.create',
    'bank_reconciliation.read',
    'bank_reconciliation.process',
    'reports.read',
    'reports.export',
    'dashboards.read',
    'dashboards.finance_read',
  ],
  'HR / Payroll Officer': [
    'master_data.read',
    'currencies.read',
    'reports.read',
    'dashboards.read',
    'employees.create',
    'employees.read',
    'employees.update',
    'employees.deactivate',
    'payroll_config.read',
    'payroll_config.update',
    'payroll_periods.create',
    'payroll_periods.read',
    'payroll_periods.close',
    'payroll.create',
    'payroll.read',
    'payroll.process',
    'payroll.cancel',
    'payroll.export',
  ],
};

async function seed(): Promise<void> {
  const uniqueNames = new Set(PERMISSIONS.map((permission) => permission.name));
  if (uniqueNames.size !== PERMISSIONS.length) {
    throw new Error('Duplicate permission names detected in PERMISSIONS array.');
  }

  for (const role of ROLES) {
    await prisma.role.upsert({
      where: { name: role.name },
      update: { description: role.description },
      create: {
        name: role.name,
        description: role.description,
      },
    });
  }

  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { name: permission.name },
      update: { description: permission.description },
      create: {
        name: permission.name,
        description: permission.description,
      },
    });
  }

  const [dbRoles, dbPermissions] = await Promise.all([
    prisma.role.findMany({ select: { id: true, name: true } }),
    prisma.permission.findMany({ select: { id: true, name: true } }),
  ]);

  const roleByName = new Map(dbRoles.map((role) => [role.name, role.id]));
  const permissionByName = new Map(
    dbPermissions.map((permission) => [permission.name, permission.id]),
  );

  for (const [roleName, permissionNames] of Object.entries(
    ROLE_PERMISSION_MATRIX,
  )) {
    const roleId = roleByName.get(roleName);
    if (!roleId) {
      throw new Error(`Role "${roleName}" not found in database.`);
    }

    const uniqueRolePermissions = new Set(permissionNames);
    if (uniqueRolePermissions.size !== permissionNames.length) {
      throw new Error(
        `Duplicate permission entries detected for role "${roleName}".`,
      );
    }

    const approvedPermissionIds: string[] = [];
    for (const permissionName of permissionNames) {
      const permissionId = permissionByName.get(permissionName);
      if (!permissionId) {
        throw new Error(
          `Permission "${permissionName}" for role "${roleName}" not found in database.`,
        );
      }
      approvedPermissionIds.push(permissionId);

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId,
            permissionId,
          },
        },
        update: {},
        create: {
          roleId,
          permissionId,
        },
      });
    }

    await prisma.rolePermission.deleteMany({
      where: {
        roleId,
        permissionId: {
          notIn: approvedPermissionIds,
        },
      },
    });
  }

  const [roleCount, permissionCount, rolePermissionCount] = await Promise.all([
    prisma.role.count(),
    prisma.permission.count(),
    prisma.rolePermission.count(),
  ]);

  console.log(
    `RBAC seed complete: ${ROLES.length} roles upserted (total in DB: ${roleCount}), ${PERMISSIONS.length} permissions upserted (total in DB: ${permissionCount}), total role_permissions in DB: ${rolePermissionCount}.`,
  );

  const DEFAULT_MILESTONE_TYPES = [
    {
      code: 'GATE_IN',
      name: 'Gate-In',
      defaultSequence: 10,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'LOADED',
      name: 'Loaded on Vessel / Aircraft',
      defaultSequence: 20,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'DEPARTED',
      name: 'Departed Origin',
      defaultSequence: 30,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'TRANSSHIPMENT',
      name: 'Transshipment',
      defaultSequence: 40,
      allowMultiple: true,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'ARRIVED',
      name: 'Arrived Destination',
      defaultSequence: 50,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'CUSTOMS_CLEARED',
      name: 'Customs Cleared',
      defaultSequence: 60,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
    {
      code: 'DELIVERED',
      name: 'Delivered (POD)',
      defaultSequence: 70,
      allowMultiple: false,
      isMandatoryForClosure: false,
      notifyCustomerByDefault: true,
    },
  ];

  for (const mt of DEFAULT_MILESTONE_TYPES) {
    await prisma.milestoneType.upsert({
      where: { code: mt.code },
      update: {
        name: mt.name,
        defaultSequence: mt.defaultSequence,
        allowMultiple: mt.allowMultiple,
        notifyCustomerByDefault: mt.notifyCustomerByDefault,
        isActive: true,
      },
      create: {
        code: mt.code,
        name: mt.name,
        mode: null,
        defaultSequence: mt.defaultSequence,
        allowMultiple: mt.allowMultiple,
        isMandatoryForClosure: mt.isMandatoryForClosure,
        notifyCustomerByDefault: mt.notifyCustomerByDefault,
        isActive: true,
      },
    });
  }

  console.log(`Milestone types upserted: ${DEFAULT_MILESTONE_TYPES.length}`);

  const OFFICIAL_INCOTERMS_2020 = [
    {
      code: 'EXW',
      name: 'Ex Works',
      description: 'Any mode — Buyer bears all costs and risks from seller premises.',
    },
    {
      code: 'FCA',
      name: 'Free Carrier',
      description: 'Any mode — Seller delivers goods to carrier nominated by buyer.',
    },
    {
      code: 'CPT',
      name: 'Carriage Paid To',
      description: 'Any mode — Seller pays freight to named destination; risk transfers on handover to carrier.',
    },
    {
      code: 'CIP',
      name: 'Carriage and Insurance Paid To',
      description: 'Any mode — Seller pays freight and insurance to named destination.',
    },
    {
      code: 'DAP',
      name: 'Delivered at Place',
      description: 'Any mode — Seller delivers ready for unloading at named destination.',
    },
    {
      code: 'DPU',
      name: 'Delivered at Place Unloaded',
      description: 'Any mode — Seller delivers and unloads goods at named destination.',
    },
    {
      code: 'DDP',
      name: 'Delivered Duty Paid',
      description: 'Any mode — Seller bears all costs, risks, and import duties to destination.',
    },
    {
      code: 'FAS',
      name: 'Free Alongside Ship',
      description: 'Sea & inland waterway — Seller delivers goods alongside the vessel at port of shipment.',
    },
    {
      code: 'FOB',
      name: 'Free on Board',
      description: 'Sea & inland waterway — Seller delivers goods on board the vessel at port of shipment.',
    },
    {
      code: 'CFR',
      name: 'Cost and Freight',
      description: 'Sea & inland waterway — Seller pays cost and freight to destination port.',
    },
    {
      code: 'CIF',
      name: 'Cost, Insurance and Freight',
      description: 'Sea & inland waterway — Seller pays cost, insurance, and freight to destination port.',
    },
  ];

  const officialCodes = OFFICIAL_INCOTERMS_2020.map((i) => i.code);

  for (const term of OFFICIAL_INCOTERMS_2020) {
    await prisma.incoterm.upsert({
      where: { code: term.code },
      update: {
        name: term.name,
        description: term.description,
        isActive: true,
      },
      create: {
        code: term.code,
        name: term.name,
        description: term.description,
        isActive: true,
      },
    });
  }

  // Delete unreferenced non-standard incoterms; deactivate any that are referenced by historical records
  await prisma.incoterm.deleteMany({
    where: {
      code: { notIn: officialCodes },
      leads: { none: {} },
      enquiries: { none: {} },
      bookings: { none: {} },
    },
  });
  await prisma.incoterm.updateMany({
    where: { code: { notIn: officialCodes } },
    data: { isActive: false },
  });

  console.log(`Official Incoterms 2020 upserted: ${OFFICIAL_INCOTERMS_2020.length}`);
}

try {
  await seed();
} finally {
  await prisma.$disconnect();
}
