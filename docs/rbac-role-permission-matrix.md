# Freight Forwarding ERP — Proposed RBAC Role-Permission Matrix

> **Status:** Proposal for Review (Not yet seeded into `role_permissions`)
> **Source Permission Catalogue:** `backend/prisma/seed.ts` (213 permissions across 11 module groups)
> **Roles Covered:** 10 internal ERP roles (external agents do not have ERP login accounts)

---

## 1. Design Principles & Segregation of Duties (SoD)

1. **Least Privilege:** Each role receives only the permissions required for its operational or financial responsibilities.
2. **No Self-Approval of Financial Transactions:**
   - **Accounts Payable:** `Accounts Payable Officer` creates/updates vendor bills and records/processes payments (`ap_bills.create`, `ap_payments.create`, `ap_payments.process`), while `Approver (Manager)` / `Finance Controller` hold `ap_bills.approve`, `ap_bills.reject`, `ap_payments.approve`, and reversals (`ap_bills.reverse`, `ap_payments.reverse`).
   - **Accounts Receivable:** `Accounts Receivable Officer` creates/updates/sends invoices (`ar_invoices.create`, `ar_invoices.update`, `ar_invoices.send`) and records/allocates receipts (`ar_receipts.create`, `ar_receipts.allocate`), while `Approver (Manager)` / `Finance Controller` hold `ar_invoices.approve`, `ar_invoices.reject`, and reversals (`ar_invoices.reverse`, `ar_receipts.reverse`).
   - **General Ledger & Journals:** `Accountant` creates journals (`journals.create`), while `Finance Controller` holds `journals.post`, `journals.reverse`, `periods.close`, and `periods.reopen`. *(See Section 5 for Accountant `periods.close` confirmation.)*
   - **Payroll:** `HR / Payroll Officer` creates and processes payroll (`payroll.create`, `payroll.process`, `payroll_periods.create`, `payroll_periods.close`), while `Approver (Manager)` / `Finance Controller` hold `payroll.approve` and `payroll.reject`. `Finance Controller` holds `payroll_periods.reopen`. `payroll.export` is strictly restricted to payroll runs in an `APPROVED` state.
3. **Maker-Checker Enforcement (User-ID & Audit-Based):**
   Role-based permissions are necessary but **not** sufficient for approvals. The backend must enforce runtime Maker-Checker checks using the **authenticated user ID** (`request.user.id`) and **transaction audit data** (`createdByUserId`, `submittedByUserId`, etc.)—never role names alone—to prevent:
   - A transaction creator from approving or rejecting their own transaction (across quotations, costings, AP bills, AP payments, AR invoices, payroll runs, and general approval workflows).
   - A user from bypassing segregation of duties by holding multiple roles in `user_roles` (e.g., a user assigned both `Accounts Payable Officer` and `Approver (Manager)` still cannot approve a bill or payment they created).
   - An approval outside the configured monetary limit in `approval_rules`.
   - An unauthorized user from approving or rejecting a transaction.
4. **Operational Completion vs. Final Financial Job Closure:**
   - `Operations Executive` is responsible for operational completion (confirming bookings, executing transport/pickups, recording shipment milestones, and uploading/verifying POD).
   - Final job closure (`jobs.close`) must **not** bypass financial completion requirements. Backend closure validation must verify that required operational milestones, POD, AP/AR processing, accruals, and `job_costing.finalize` are complete before a job transitions to financially closed. `Finance Controller` oversees financial finalization (`job_costing.finalize`) and closed-job reopening (`jobs.reopen`).
5. **System Administrator Isolation:** `System Administrator` manages users, roles, permissions, system settings, master data, notification templates, and audit logs—**not** financial approvals, journal posting, or payroll processing/approval.
6. **Destructive `*.delete` Permissions Excluded by Default:** Permanent deletion (`customers.delete`, `vendors.delete`, `agents.delete`, `agent_coverage.delete`, `quotations.delete`, `jobs.delete`, `shipments.delete`, `documents.delete`) is **not assigned** to any role in this baseline proposal; `*.deactivate`, `*.cancel`, `*.archive`, or `*.reverse` are used instead to preserve audit trails and financial/operational history.

---

## 2. High-Level Module Access Matrix

| Module Group | SysAdmin | Sales/CS | Ops Exec | AP Officer | AR Officer | Collections | Approver (Mgr) | Finance Ctrl | Accountant | HR/Payroll |
|---|---|---|---|---|---|---|---|---|---|---|
| Users, RBAC & Settings | Full | — | — | — | — | — | — | Audit/Read | — | — |
| Master Data, Carriers, Tax, FX | Config | Read | Read/Carriers | Read | Read | Read | Read | Tax/FX/Read | Read | Read |
| Agents & Coverage | Read | Read | Manage | Read | Read | — | Read | Read | — | — |
| Leads, Enquiries & Rate Req | — | Full | Rate Req/Read | — | — | — | Read | Read | — | — |
| Customers, Credit, Costing, Quotes | — | Sales/Quote | Costing | — | Credit Read | Credit Hold | Approve | Credit/Approve | — | — |
| Bookings, Jobs, Transport, Milestones | — | Booking/Read | Full Ops | Read | Read | Read | Read | Read | Read | — |
| Documents, POD & Notifications | Templates | Notify/Read | Docs & POD | Read | Notify/Read | Read | Read | Read | Read | — |
| Vendors & Accounts Payable | — | — | Read | Create/Process | — | — | Approve | Approve/Reverse | Read | — |
| Billing, AR & Collections | — | Read | Read | — | Create/Alloc | Collections | Approve | Approve/Reverse | Read | — |
| Job Costing, GL, Bank & Reports | — | Sales Dash | Ops Cost/Dash | Read/Reports | Read/Reports | Read/Reports | Approve/Dash | Full Control | Prepare/Reconcile | — |
| HR & Payroll | — | — | — | — | — | — | Payroll Approve | Payroll Approve | — | Full HR/Process |

---

## 3. Detailed Role-by-Role Permission Assignments

### 3.1 System Administrator
**Responsibility:** User lifecycle, RBAC assignment, system configuration, master data setup, notification templates, and audit log review.

- **Granted:**
  - **Users & RBAC:** `users.create`, `users.read`, `users.update`, `users.deactivate`, `roles.read`, `roles.assign`, `permissions.read`, `audit_logs.read`, `settings.read`, `settings.update`
  - **Master Data & Currencies:** `master_data.create`, `master_data.read`, `master_data.update`, `master_data.deactivate`, `currencies.create`, `currencies.read`, `currencies.update`, `currencies.deactivate`, `carriers.read`, `taxes.read`, `exchange_rates.read`
  - **Reference Read & Templates:** `agents.read`, `agent_coverage.read`, `notifications.read`, `notifications.templates_manage`, `dashboards.read`
- **Intentionally Not Assigned:** All financial transaction approvals (`ap_bills.approve`, `ap_payments.approve`, `ar_invoices.approve`, `payroll.approve`), journal posting (`journals.post`), credit overrides (`customer_credit.release`), payroll data (`employees.*`, `payroll.*`), and operational deletions (`*.delete`).

---

### 3.2 Sales / Customer Service
**Responsibility:** Lead capture, email enquiry matching, sales enquiries, vendor rate requests, customer onboarding, costings, quotations, initial bookings, and customer notifications.

- **Granted:**
  - **Master Data & Agents (Read):** `master_data.read`, `carriers.read`, `currencies.read`, `exchange_rates.read`, `taxes.read`, `agents.read`, `agent_coverage.read`
  - **Leads & Email Enquiries:** `leads.create`, `leads.read`, `leads.update`, `leads.assign`, `leads.convert`, `leads.archive`, `email_enquiries.read`, `email_enquiries.match`, `email_enquiries.ignore`
  - **Enquiries & Rate Requests:** `enquiries.create`, `enquiries.read`, `enquiries.update`, `enquiries.assign`, `enquiries.cancel`, `rate_requests.create`, `rate_requests.read`, `rate_requests.update`, `rate_requests.send`, `rate_requests.cancel`
  - **Customers, Costing & Quotations:** `customers.create`, `customers.read`, `customers.update`, `customers.deactivate`, `customer_credit.read`, `customer_credit.check`, `costings.create`, `costings.read`, `costings.update`, `quotations.create`, `quotations.read`, `quotations.update`, `quotations.send`, `quotations.cancel`
  - **Bookings, Shipments & Notifications (Visibility):** `bookings.create`, `bookings.read`, `bookings.update`, `jobs.read`, `shipments.read`, `milestones.read`, `documents.read`, `pod.read`, `notifications.read`, `notifications.send`, `notifications.retry`, `ar_invoices.read`
  - **Dashboards & Reports:** `dashboards.read`, `dashboards.sales_read`, `reports.read`
- **Intentionally Not Assigned:** `quotations.approve`, `quotations.reject`, `costings.approve`, `costings.reject` (must be approved by `Approver (Manager)`), `customer_credit.limit_update`, `customer_credit.hold`, `customer_credit.release`, `bookings.confirm`, `jobs.close`, all AP/GL/Payroll permissions, and `*.delete`.

---

### 3.3 Operations Executive
**Responsibility:** Partner agent/carrier coordination, booking confirmation, job execution, pickups, inland transport, shipment milestones, document versioning, POD upload, and operational job costing.

- **Granted:**
  - **Master Data & Carriers:** `master_data.read`, `carriers.create`, `carriers.read`, `carriers.update`, `carriers.deactivate`, `currencies.read`, `exchange_rates.read`, `taxes.read`
  - **Agents & Coverage:** `agents.create`, `agents.read`, `agents.update`, `agents.deactivate`, `agent_coverage.create`, `agent_coverage.read`, `agent_coverage.update`
  - **Enquiries, Rate Requests & Costing:** `enquiries.read`, `rate_requests.create`, `rate_requests.read`, `rate_requests.update`, `rate_requests.send`, `rate_requests.cancel`, `customers.read`, `customer_credit.read`, `customer_credit.check`, `costings.create`, `costings.read`, `costings.update`, `quotations.read`
  - **Bookings, Jobs, Transport & Milestones:** `bookings.create`, `bookings.read`, `bookings.update`, `bookings.confirm`, `bookings.cancel`, `jobs.create`, `jobs.read`, `jobs.update`, `jobs.assign`, `jobs.cancel`, `jobs.close`, `pickups.create`, `pickups.read`, `pickups.update`, `pickups.cancel`, `transport.create`, `transport.read`, `transport.update`, `transport.cancel`, `shipments.create`, `shipments.read`, `shipments.update`, `milestones.create`, `milestones.read`, `milestones.update`
  - **Documents, POD & Notifications:** `documents.upload`, `documents.read`, `documents.version_create`, `documents.version_read`, `documents.archive`, `pod.upload`, `pod.read`, `pod.verify`, `notifications.read`, `notifications.send`, `notifications.retry`
  - **Job Costing & Vendors (Read/Update):** `vendors.read`, `job_costing.read`, `job_costing.update`, `dashboards.read`, `dashboards.operations_read`, `reports.read`
- **Intentionally Not Assigned:** `jobs.reopen`, `job_costing.finalize` (Finance Controller), `ap_bills.*`, `ar_invoices.*`, `journals.*`, `approvals.*`, and `*.delete`.

---

### 3.4 Accounts Payable Officer
**Responsibility:** Vendor master maintenance, entering vendor bills, and preparing/processing approved vendor payments.

- **Granted:**
  - **Reference Read:** `master_data.read`, `carriers.read`, `agents.read`, `currencies.read`, `exchange_rates.read`, `taxes.read`, `jobs.read`, `shipments.read`, `documents.read`, `pod.read`, `job_costing.read`
  - **Vendors & AP:** `vendors.create`, `vendors.read`, `vendors.update`, `vendors.deactivate`, `ap_bills.create`, `ap_bills.read`, `ap_bills.update`, `ap_bills.cancel`, `ap_payments.create`, `ap_payments.read`, `ap_payments.process`, `ap_payments.cancel`
  - **Reports & Dashboards:** `dashboards.read`, `reports.read`
- **Intentionally Not Assigned:** `ap_bills.approve`, `ap_bills.reject`, `ap_bills.reverse`, `ap_payments.approve`, `ap_payments.reverse` (SoD: cannot approve or reverse own bills/payments), `journals.post`, `ar_invoices.*`, `payroll.*`, and `vendors.delete`.

---

### 3.5 Accounts Receivable Officer
**Responsibility:** Customer billing, issuing approved invoices, recording and allocating customer receipts, and viewing credit status.

- **Granted:**
  - **Reference Read:** `master_data.read`, `carriers.read`, `agents.read`, `currencies.read`, `exchange_rates.read`, `taxes.read`, `customers.read`, `customer_credit.read`, `customer_credit.check`, `quotations.read`, `bookings.read`, `jobs.read`, `shipments.read`, `documents.read`, `pod.read`, `job_costing.read`
  - **AR & Receipts:** `ar_invoices.create`, `ar_invoices.read`, `ar_invoices.update`, `ar_invoices.send`, `ar_invoices.cancel`, `ar_receipts.create`, `ar_receipts.read`, `ar_receipts.allocate`
  - **Notifications & Reports:** `notifications.read`, `notifications.send`, `dashboards.read`, `reports.read`
- **Intentionally Not Assigned:** `ar_invoices.approve`, `ar_invoices.reject`, `ar_invoices.reverse`, `ar_receipts.reverse` (SoD), `customer_credit.limit_update`, `customer_credit.hold`, `customer_credit.release`, `ap_bills.*`, `journals.post`, and `payroll.*`.

---

### 3.6 Collections Officer
**Responsibility:** Managing overdue customer receivables, logging follow-ups, escalating delinquent accounts, and placing/requesting credit holds.

- **Granted:**
  - **Reference Read:** `master_data.read`, `currencies.read`, `customers.read`, `jobs.read`, `documents.read`, `pod.read`, `ar_invoices.read`, `ar_receipts.read`, `notifications.read`, `notifications.send`
  - **Credit & Collections:** `customer_credit.read`, `customer_credit.check`, `customer_credit.hold`, `collections.read`, `collections.update`, `collections.assign`, `collections.escalate`, `collections.close`
  - **Reports & Dashboards:** `dashboards.read`, `reports.read`
- **Intentionally Not Assigned:** `customer_credit.limit_update`, `customer_credit.release` (credit limit changes and hold overrides require Finance Controller / Approver), `ar_invoices.create`, `ar_receipts.create`, `ar_receipts.reverse`, `ap_bills.*`, and `journals.*`.

---

### 3.7 Approver (Manager)
**Responsibility:** Operational and commercial approvals (costings, quotations, general approval queue, AP/AR/payroll approvals within configured approval limits).

- **Granted:**
  - **Visibility (Read):** `master_data.read`, `carriers.read`, `agents.read`, `agent_coverage.read`, `currencies.read`, `exchange_rates.read`, `taxes.read`, `leads.read`, `enquiries.read`, `rate_requests.read`, `customers.read`, `customer_credit.read`, `costings.read`, `quotations.read`, `bookings.read`, `jobs.read`, `shipments.read`, `documents.read`, `pod.read`, `vendors.read`, `ap_bills.read`, `ap_payments.read`, `ar_invoices.read`, `ar_receipts.read`, `collections.read`, `job_costing.read`, `payroll.read`
  - **Approvals:** `costings.approve`, `costings.reject`, `quotations.approve`, `quotations.reject`, `approvals.read`, `approvals.approve`, `approvals.reject`, `ap_bills.approve`, `ap_bills.reject`, `ap_payments.approve`, `ar_invoices.approve`, `ar_invoices.reject`, `payroll.approve`, `payroll.reject`
  - **Dashboards & Reports:** `dashboards.read`, `dashboards.operations_read`, `dashboards.sales_read`, `reports.read`
- **Intentionally Not Assigned:** Transaction creation/editing (`ap_bills.create`, `ar_invoices.create`, `payroll.process`, `journals.create`), `periods.close`, `periods.reopen`, `approval_rules.*` (cannot alter own approval limits), and `*.reverse`.

---

### 3.8 Finance Controller
**Responsibility:** Financial governance, credit limits/overrides, approval rules configuration, chart of accounts & accounting config, journal posting/reversal, period close/reopen, job costing finalization, bank reconciliation approval, and executive finance reporting.

- **Granted:**
  - **Governance, Credit & Approval Rules:** `audit_logs.read`, `approval_rules.create`, `approval_rules.read`, `approval_rules.update`, `approval_rules.deactivate`, `approvals.read`, `approvals.approve`, `approvals.reject`, `customer_credit.read`, `customer_credit.check`, `customer_credit.limit_update`, `customer_credit.hold`, `customer_credit.release`
  - **Financial Config & FX:** `master_data.read`, `taxes.create`, `taxes.read`, `taxes.update`, `taxes.deactivate`, `currencies.read`, `exchange_rates.create`, `exchange_rates.read`, `exchange_rates.update`, `chart_of_accounts.create`, `chart_of_accounts.read`, `chart_of_accounts.update`, `chart_of_accounts.deactivate`, `accounting_config.read`, `accounting_config.update`
  - **Operational & AP/AR Oversight:** `customers.read`, `vendors.read`, `agents.read`, `carriers.read`, `costings.read`, `costings.approve`, `costings.reject`, `quotations.read`, `quotations.approve`, `quotations.reject`, `bookings.read`, `jobs.read`, `jobs.reopen`, `shipments.read`, `documents.read`, `pod.read`, `ap_bills.read`, `ap_bills.approve`, `ap_bills.reject`, `ap_bills.reverse`, `ap_payments.read`, `ap_payments.approve`, `ap_payments.reverse`, `ar_invoices.read`, `ar_invoices.approve`, `ar_invoices.reject`, `ar_invoices.reverse`, `ar_receipts.read`, `ar_receipts.reverse`, `collections.read`
  - **Job Costing, Accruals, GL & Banking:** `job_costing.read`, `job_costing.finalize`, `accruals.create`, `accruals.read`, `accruals.reverse`, `ledger.read`, `journals.create`, `journals.read`, `journals.post`, `journals.reverse`, `periods.close`, `periods.reopen`, `bank_accounts.create`, `bank_accounts.read`, `bank_accounts.update`, `bank_accounts.deactivate`, `bank_reconciliation.read`, `bank_reconciliation.approve`
  - **Payroll Oversight & Reporting:** `payroll.read`, `payroll.approve`, `payroll.reject`, `payroll_periods.read`, `payroll_periods.reopen`, `reports.read`, `reports.export`, `dashboards.read`, `dashboards.finance_read`
- **Intentionally Not Assigned:** `users.create`, `roles.assign`, `settings.update` (System Admin), operational execution (`jobs.create`, `pickups.*`, `transport.*`), `payroll.process`, and `*.delete`.

---

### 3.9 Accountant
**Responsibility:** Day-to-day accounting: preparing journal entries, managing accruals, maintaining exchange rates, preparing bank reconciliations, and generating financial reports.

- **Granted:**
  - **Reference & Accounting Config (Read):** `master_data.read`, `taxes.read`, `currencies.read`, `exchange_rates.create`, `exchange_rates.read`, `exchange_rates.update`, `chart_of_accounts.read`, `accounting_config.read`, `customers.read`, `vendors.read`, `jobs.read`, `shipments.read`, `documents.read`, `ap_bills.read`, `ap_payments.read`, `ar_invoices.read`, `ar_receipts.read`, `collections.read`
  - **Job Costing, Accruals & GL Preparation:** `job_costing.read`, `job_costing.update`, `accruals.create`, `accruals.read`, `ledger.read`, `journals.create`, `journals.read`
  - **Bank Reconciliation & Reports:** `bank_accounts.read`, `bank_reconciliation.create`, `bank_reconciliation.read`, `bank_reconciliation.process`, `reports.read`, `reports.export`, `dashboards.read`, `dashboards.finance_read`
- **Intentionally Not Assigned:** `journals.post`, `journals.reverse`, `periods.close` *(default: `Finance Controller` only; see Section 5)*, `periods.reopen`, `bank_reconciliation.approve`, `accruals.reverse`, `chart_of_accounts.create`, `accounting_config.update`, `ap_bills.approve`, `ar_invoices.approve`, and `payroll.*`.

---

### 3.10 HR / Payroll Officer
**Responsibility:** Employee lifecycle management, payroll configuration, payroll period creation/closing, and payroll calculation/export.

- **Granted:**
  - **Reference Read:** `master_data.read`, `currencies.read`, `reports.read`, `dashboards.read`
  - **HR & Payroll:** `employees.create`, `employees.read`, `employees.update`, `employees.deactivate`, `payroll_config.read`, `payroll_config.update`, `payroll_periods.create`, `payroll_periods.read`, `payroll_periods.close`, `payroll.create`, `payroll.read`, `payroll.process`, `payroll.cancel`, `payroll.export`
- **Intentionally Not Assigned:** `payroll.approve`, `payroll.reject` (SoD: cannot approve own payroll run), `payroll_periods.reopen` (restricted to `Finance Controller`), and all commercial, operational, AP, AR, and GL permissions.

---

## 4. Permissions Intentionally Excluded from All Roles (Pending Policy / Never Auto-Assigned)

These permissions exist in `prisma/seed.ts` but are **not** assigned to any role in this baseline proposal:

1. **Permanent Destructive Deletions (8):**
   - `customers.delete`, `vendors.delete`, `agents.delete`, `agent_coverage.delete`, `quotations.delete`, `jobs.delete`, `shipments.delete`, `documents.delete`
   - *Reason:* Permanent deletion risks breaking foreign-key references, audit trails, and statutory financial/customs retention. Use `*.deactivate`, `*.cancel`, or `*.archive` instead unless a strict draft-only cleanup policy is approved.

---

## 5. Assumptions Requiring Client Confirmation

1. **Accounting Period Closure (`periods.close`) & Journal Posting (`journals.post`):** Both `periods.close` and `journals.post` are assigned to `Finance Controller` only by default. Confirm whether senior `Accountant` users should be granted `periods.close` or `journals.post` for routine period-end operations.
2. **Approval Limits:** `Approver (Manager)` and `Finance Controller` both hold `ap_bills.approve`, `ap_payments.approve`, `ar_invoices.approve`, `quotations.approve`, and `payroll.approve`. Runtime enforcement of monetary thresholds must be governed by `approval_rules` configuration alongside Maker-Checker user-ID checks.
3. **Payroll Export (`payroll.export`):** `HR / Payroll Officer` holds `payroll.export` to generate bank disbursement files **only when the payroll run is in `APPROVED` status**. Confirm whether exporting bank disbursement files should additionally require second-person authorization (`Finance Controller` or `Accounts Payable Officer` co-signoff).
4. **Job Closure & Reopening:** `Operations Executive` may mark operational work complete and invoke `jobs.close` only when all required operational milestones, POD, AP/AR processing, accruals, and `job_costing.finalize` checks pass; only `Finance Controller` holds `job_costing.finalize` and `jobs.reopen`. Confirm whether final `jobs.close` should remain gated on `Operations Executive` + financial checks or be restricted solely to `Finance Controller`.
5. **External Agents:** Confirmed that partner agents do not receive ERP login accounts; all agent and coverage management is performed internally by `Operations Executive`.
