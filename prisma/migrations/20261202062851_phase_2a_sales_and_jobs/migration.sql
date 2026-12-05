-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'NOTIFIED', 'NO_AGENT_MATCH', 'CONVERTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('QUEUED', 'ACCEPTED_BY_SMTP', 'DELIVERED', 'BOUNCED', 'FAILED');

-- CreateEnum
CREATE TYPE "EnquiryStatus" AS ENUM ('OPEN', 'QUOTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RateRequestStatus" AS ENUM ('DRAFT', 'SENT', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CostingVersionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "QuotationStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SENT', 'WON', 'LOST', 'EXPIRED');

-- CreateEnum
CREATE TYPE "QuotationVersionStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ApprovalEntityType" AS ENUM ('COSTING_VERSION', 'QUOTATION_VERSION', 'JOB_CREDIT_HOLD', 'JOB_REOPEN');

-- CreateEnum
CREATE TYPE "ApprovalRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalStepStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ApprovalActionType" AS ENUM ('SUBMITTED', 'APPROVED', 'REJECTED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "BookingStatus" AS ENUM ('CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "JobOperationalStatus" AS ENUM ('CREATED', 'BOOKED', 'IN_HANDLING', 'DOCUMENTED_CLEARED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "JobApBillingStatus" AS ENUM ('PENDING', 'PARTIAL', 'COMPLETE');

-- CreateEnum
CREATE TYPE "JobApSettlementStatus" AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID');

-- CreateEnum
CREATE TYPE "JobArBillingStatus" AS ENUM ('UNBILLED', 'PARTIALLY_BILLED', 'FULLY_BILLED');

-- CreateEnum
CREATE TYPE "JobArSettlementStatus" AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID');

-- CreateEnum
CREATE TYPE "JobClosureStatus" AS ENUM ('OPEN', 'READY_FOR_CLOSURE', 'CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "CarrierBookingStatus" AS ENUM ('BOOKED', 'CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CreditCheckResult" AS ENUM ('PASS', 'CREDIT_HOLD');

-- CreateEnum
CREATE TYPE "CreditExposureSource" AS ENUM ('OPEN_AR_INVOICE', 'UNBILLED_JOB', 'NEW_JOB');

-- CreateEnum
CREATE TYPE "FxConversionPath" AS ENUM ('IDENTITY', 'DIRECT', 'INVERSE', 'VIA_BASE');

-- CreateEnum
CREATE TYPE "FxLegDirection" AS ENUM ('DIRECT', 'INVERSE');

-- CreateEnum
CREATE TYPE "CreditHoldReleaseType" AS ENUM ('ADVANCE_PAYMENT', 'MANAGEMENT_APPROVAL');

-- CreateTable
CREATE TABLE "leads" (
    "id" UUID NOT NULL,
    "customer_name" VARCHAR(200) NOT NULL,
    "contact_person" VARCHAR(150),
    "contact_email" VARCHAR(255),
    "contact_phone" VARCHAR(50),
    "origin" VARCHAR(200) NOT NULL,
    "destination" VARCHAR(200) NOT NULL,
    "mode" "TransportMode" NOT NULL,
    "cargo_description" TEXT,
    "notes" TEXT,
    "country_id" UUID NOT NULL,
    "state_id" UUID,
    "city_id" UUID,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "assigned_to_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_email_logs" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "agent_id" UUID,
    "internal_user_id" UUID,
    "notification_template_id" UUID,
    "recipient_email" VARCHAR(255) NOT NULL,
    "delivery_status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "error_message" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_email_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_enquiries" (
    "id" UUID NOT NULL,
    "enquiry_no" VARCHAR(40) NOT NULL,
    "lead_id" UUID,
    "customer_id" UUID,
    "origin_port_id" UUID,
    "destination_port_id" UUID,
    "mode" "TransportMode" NOT NULL,
    "incoterm_id" UUID,
    "cargo_description" TEXT,
    "status" "EnquiryStatus" NOT NULL DEFAULT 'OPEN',
    "assigned_to_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_enquiries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_requests" (
    "id" UUID NOT NULL,
    "request_no" VARCHAR(40) NOT NULL,
    "enquiry_id" UUID NOT NULL,
    "origin_port_id" UUID,
    "destination_port_id" UUID,
    "mode" "TransportMode" NOT NULL,
    "due_by" TIMESTAMP(3),
    "notes" TEXT,
    "status" "RateRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_rate_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_request_items" (
    "id" UUID NOT NULL,
    "rate_request_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "description" VARCHAR(255),
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "container_type_id" UUID,

    CONSTRAINT "vendor_rate_request_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_request_recipients" (
    "id" UUID NOT NULL,
    "rate_request_id" UUID NOT NULL,
    "vendor_id" UUID,
    "agent_id" UUID,
    "recipient_email" VARCHAR(255) NOT NULL,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_rate_request_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_responses" (
    "id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "total_quoted_amount" DECIMAL(18,4) NOT NULL,
    "valid_until" DATE,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_rate_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_rate_response_lines" (
    "id" UUID NOT NULL,
    "rate_response_id" UUID NOT NULL,
    "rate_request_item_id" UUID NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "currency_id" UUID NOT NULL,
    "is_selected" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,

    CONSTRAINT "vendor_rate_response_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "costings" (
    "id" UUID NOT NULL,
    "costing_no" VARCHAR(40) NOT NULL,
    "enquiry_id" UUID NOT NULL,
    "current_version_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "costings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "costing_versions" (
    "id" UUID NOT NULL,
    "costing_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "total_buying" DECIMAL(18,4) NOT NULL,
    "margin_amount" DECIMAL(18,4) NOT NULL,
    "margin_percent" DECIMAL(7,4) NOT NULL,
    "total_selling" DECIMAL(18,4) NOT NULL,
    "valid_until" DATE NOT NULL,
    "status" "CostingVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "costing_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "costing_lines" (
    "id" UUID NOT NULL,
    "costing_version_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "vendor_id" UUID,
    "vendor_rate_response_line_id" UUID,
    "buying_rate" DECIMAL(18,4) NOT NULL,
    "margin" DECIMAL(18,4) NOT NULL,
    "selling_rate" DECIMAL(18,4) NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,

    CONSTRAINT "costing_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotations" (
    "id" UUID NOT NULL,
    "quotation_no" VARCHAR(40) NOT NULL,
    "customer_id" UUID,
    "enquiry_id" UUID NOT NULL,
    "current_version_id" UUID,
    "approved_version_id" UUID,
    "status" "QuotationStatus" NOT NULL DEFAULT 'DRAFT',
    "status_reason" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_versions" (
    "id" UUID NOT NULL,
    "quotation_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "costing_version_id" UUID,
    "document_template_id" UUID,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "subtotal" DECIMAL(18,4) NOT NULL,
    "tax_total" DECIMAL(18,4) NOT NULL,
    "total_amount" DECIMAL(18,4) NOT NULL,
    "valid_until" DATE NOT NULL,
    "status" "QuotationVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "is_locked" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quotation_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_lines" (
    "id" UUID NOT NULL,
    "quotation_version_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "description" VARCHAR(255),
    "quantity" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(18,4) NOT NULL,
    "tax_type_id" UUID,
    "tax_percentage_snapshot" DECIMAL(6,3),
    "tax_amount" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "line_total" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "quotation_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quotation_follow_ups" (
    "id" UUID NOT NULL,
    "quotation_id" UUID NOT NULL,
    "remind_at" TIMESTAMP(3) NOT NULL,
    "assigned_to_id" UUID,
    "is_completed" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quotation_follow_ups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_policies" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "entity_type" "ApprovalEntityType" NOT NULL,
    "currency_id" UUID,
    "min_amount" DECIMAL(18,4),
    "max_amount" DECIMAL(18,4),
    "min_margin_percent" DECIMAL(7,4),
    "priority" INTEGER NOT NULL DEFAULT 100,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_policy_steps" (
    "id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "role_id" UUID NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "approval_policy_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_requests" (
    "id" UUID NOT NULL,
    "entity_type" "ApprovalEntityType" NOT NULL,
    "policy_id" UUID,
    "policy_code_snapshot" VARCHAR(50),
    "policy_name_snapshot" VARCHAR(150),
    "min_amount_snapshot" DECIMAL(18,4),
    "max_amount_snapshot" DECIMAL(18,4),
    "min_margin_percent_snapshot" DECIMAL(7,4),
    "currency_id_snapshot" UUID,
    "requested_by_id" UUID NOT NULL,
    "amount" DECIMAL(18,4),
    "currency_id" UUID,
    "current_step" INTEGER NOT NULL DEFAULT 1,
    "total_steps" INTEGER NOT NULL DEFAULT 1,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
    "costing_version_id" UUID,
    "quotation_version_id" UUID,
    "job_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approval_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_request_steps" (
    "id" UUID NOT NULL,
    "approval_request_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "required_role_id" UUID NOT NULL,
    "is_required" BOOLEAN NOT NULL DEFAULT true,
    "status" "ApprovalStepStatus" NOT NULL DEFAULT 'PENDING',
    "acted_by_id" UUID,
    "acted_at" TIMESTAMP(3),
    "comment" TEXT,

    CONSTRAINT "approval_request_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_actions" (
    "id" UUID NOT NULL,
    "approval_request_id" UUID NOT NULL,
    "step_order" INTEGER NOT NULL,
    "actor_id" UUID NOT NULL,
    "action" "ApprovalActionType" NOT NULL,
    "comment" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "booking_no" VARCHAR(40) NOT NULL,
    "quotation_version_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "branch_id" UUID,
    "mode" "TransportMode" NOT NULL,
    "origin_port_id" UUID,
    "destination_port_id" UUID,
    "incoterm_id" UUID,
    "status" "BookingStatus" NOT NULL DEFAULT 'CONFIRMED',
    "confirmed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL,
    "job_no" VARCHAR(40) NOT NULL,
    "booking_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "branch_id" UUID,
    "mode" "TransportMode" NOT NULL,
    "origin_port_id" UUID,
    "destination_port_id" UUID,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "budget_revenue_total" DECIMAL(18,4) NOT NULL,
    "budget_cost_total" DECIMAL(18,4) NOT NULL,
    "operational_status" "JobOperationalStatus" NOT NULL DEFAULT 'CREATED',
    "ap_billing_status" "JobApBillingStatus" NOT NULL DEFAULT 'PENDING',
    "ap_settlement_status" "JobApSettlementStatus" NOT NULL DEFAULT 'UNPAID',
    "ar_billing_status" "JobArBillingStatus" NOT NULL DEFAULT 'UNBILLED',
    "ar_settlement_status" "JobArSettlementStatus" NOT NULL DEFAULT 'UNPAID',
    "closure_status" "JobClosureStatus" NOT NULL DEFAULT 'OPEN',
    "is_credit_hold" BOOLEAN NOT NULL DEFAULT false,
    "is_read_only" BOOLEAN NOT NULL DEFAULT false,
    "assigned_to_id" UUID,
    "created_by_id" UUID,
    "closed_by_id" UUID,
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_budget_lines" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "budget_cost" DECIMAL(18,4) NOT NULL,
    "budget_revenue" DECIMAL(18,4) NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_budget_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carrier_bookings" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "carrier_id" UUID NOT NULL,
    "carrier_booking_ref" VARCHAR(100) NOT NULL,
    "committed_cost" DECIMAL(18,4) NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "vessel_flight_no" VARCHAR(100),
    "etd" TIMESTAMP(3),
    "eta" TIMESTAMP(3),
    "status" "CarrierBookingStatus" NOT NULL DEFAULT 'BOOKED',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carrier_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_transports" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "vendor_id" UUID,
    "transporter_name" VARCHAR(150),
    "vehicle_no" VARCHAR(60),
    "driver_name" VARCHAR(120),
    "driver_phone" VARCHAR(50),
    "container_no" VARCHAR(40),
    "container_type_id" UUID,
    "seal_no" VARCHAR(60),
    "pickup_at" TIMESTAMP(3),
    "stuffing_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_transports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_additional_costs" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "charge_code_id" UUID NOT NULL,
    "vendor_id" UUID,
    "amount" DECIMAL(18,4) NOT NULL,
    "currency_id" UUID NOT NULL,
    "exchange_rate_snapshot" DECIMAL(18,6) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_additional_costs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_checks" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "currency_id" UUID NOT NULL,
    "open_invoices_amount" DECIMAL(18,4) NOT NULL,
    "unbilled_jobs_amount" DECIMAL(18,4) NOT NULL,
    "new_job_budget_amount" DECIMAL(18,4) NOT NULL,
    "credit_limit_snapshot" DECIMAL(18,4) NOT NULL,
    "result" "CreditCheckResult" NOT NULL,
    "checked_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credit_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_check_lines" (
    "id" UUID NOT NULL,
    "credit_check_id" UUID NOT NULL,
    "source_type" "CreditExposureSource" NOT NULL,
    "source_job_id" UUID,
    "source_ar_invoice_id" UUID,
    "original_currency_id" UUID NOT NULL,
    "original_amount" DECIMAL(18,4) NOT NULL,
    "target_currency_id" UUID NOT NULL,
    "conversion_path" "FxConversionPath" NOT NULL,
    "final_applied_rate" DECIMAL(18,6) NOT NULL,
    "converted_amount" DECIMAL(18,4) NOT NULL,
    "rounding_scale" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credit_check_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_credit_check_fx_legs" (
    "id" UUID NOT NULL,
    "credit_check_line_id" UUID NOT NULL,
    "leg_order" INTEGER NOT NULL,
    "exchange_rate_id" UUID NOT NULL,
    "from_currency_id" UUID NOT NULL,
    "to_currency_id" UUID NOT NULL,
    "direction" "FxLegDirection" NOT NULL,
    "stored_rate" DECIMAL(18,6) NOT NULL,
    "effective_rate" DECIMAL(18,6) NOT NULL,
    "rate_effective_from" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_credit_check_fx_legs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "credit_hold_releases" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "release_type" "CreditHoldReleaseType" NOT NULL,
    "approval_request_id" UUID,
    "payment_reference" VARCHAR(120),
    "released_by_id" UUID,
    "reason" TEXT NOT NULL,
    "released_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_hold_releases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_reopen_logs" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "approval_request_id" UUID NOT NULL,
    "requested_by_id" UUID,
    "approved_by_id" UUID,
    "reopened_by_id" UUID,
    "reason" TEXT NOT NULL,
    "previous_closed_at" TIMESTAMP(3),
    "reopened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_reopen_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leads_country_id_state_id_city_id_idx" ON "leads"("country_id", "state_id", "city_id");

-- CreateIndex
CREATE INDEX "leads_status_assigned_to_id_idx" ON "leads"("status", "assigned_to_id");

-- CreateIndex
CREATE INDEX "lead_email_logs_lead_id_delivery_status_idx" ON "lead_email_logs"("lead_id", "delivery_status");

-- CreateIndex
CREATE INDEX "lead_email_logs_agent_id_idx" ON "lead_email_logs"("agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_enquiries_enquiry_no_key" ON "sales_enquiries"("enquiry_no");

-- CreateIndex
CREATE UNIQUE INDEX "sales_enquiries_lead_id_key" ON "sales_enquiries"("lead_id");

-- CreateIndex
CREATE INDEX "sales_enquiries_status_assigned_to_id_idx" ON "sales_enquiries"("status", "assigned_to_id");

-- CreateIndex
CREATE INDEX "sales_enquiries_customer_id_idx" ON "sales_enquiries"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_rate_requests_request_no_key" ON "vendor_rate_requests"("request_no");

-- CreateIndex
CREATE INDEX "vendor_rate_requests_enquiry_id_status_idx" ON "vendor_rate_requests"("enquiry_id", "status");

-- CreateIndex
CREATE INDEX "vendor_rate_request_items_charge_code_id_idx" ON "vendor_rate_request_items"("charge_code_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_rate_request_items_rate_request_id_line_no_key" ON "vendor_rate_request_items"("rate_request_id", "line_no");

-- CreateIndex
CREATE INDEX "vendor_rate_request_recipients_rate_request_id_idx" ON "vendor_rate_request_recipients"("rate_request_id");

-- CreateIndex
CREATE INDEX "vendor_rate_request_recipients_vendor_id_idx" ON "vendor_rate_request_recipients"("vendor_id");

-- CreateIndex
CREATE INDEX "vendor_rate_request_recipients_agent_id_idx" ON "vendor_rate_request_recipients"("agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_rate_responses_recipient_id_revision_no_key" ON "vendor_rate_responses"("recipient_id", "revision_no");

-- CreateIndex
CREATE INDEX "vendor_rate_response_lines_rate_response_id_idx" ON "vendor_rate_response_lines"("rate_response_id");

-- CreateIndex
CREATE INDEX "vendor_rate_response_lines_rate_request_item_id_is_selected_idx" ON "vendor_rate_response_lines"("rate_request_item_id", "is_selected");

-- CreateIndex
CREATE UNIQUE INDEX "costings_costing_no_key" ON "costings"("costing_no");

-- CreateIndex
CREATE INDEX "costings_enquiry_id_idx" ON "costings"("enquiry_id");

-- CreateIndex
CREATE UNIQUE INDEX "costings_current_version_id_id_key" ON "costings"("current_version_id", "id");

-- CreateIndex
CREATE INDEX "costing_versions_costing_id_status_idx" ON "costing_versions"("costing_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "costing_versions_costing_id_version_no_key" ON "costing_versions"("costing_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "costing_versions_id_costing_id_key" ON "costing_versions"("id", "costing_id");

-- CreateIndex
CREATE UNIQUE INDEX "costing_lines_costing_version_id_line_no_key" ON "costing_lines"("costing_version_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "quotations_quotation_no_key" ON "quotations"("quotation_no");

-- CreateIndex
CREATE INDEX "quotations_customer_id_status_idx" ON "quotations"("customer_id", "status");

-- CreateIndex
CREATE INDEX "quotations_enquiry_id_idx" ON "quotations"("enquiry_id");

-- CreateIndex
CREATE UNIQUE INDEX "quotations_current_version_id_id_key" ON "quotations"("current_version_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "quotations_approved_version_id_id_key" ON "quotations"("approved_version_id", "id");

-- CreateIndex
CREATE INDEX "quotation_versions_quotation_id_status_idx" ON "quotation_versions"("quotation_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_versions_quotation_id_version_no_key" ON "quotation_versions"("quotation_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_versions_id_quotation_id_key" ON "quotation_versions"("id", "quotation_id");

-- CreateIndex
CREATE UNIQUE INDEX "quotation_lines_quotation_version_id_line_no_key" ON "quotation_lines"("quotation_version_id", "line_no");

-- CreateIndex
CREATE INDEX "quotation_follow_ups_quotation_id_is_completed_idx" ON "quotation_follow_ups"("quotation_id", "is_completed");

-- CreateIndex
CREATE INDEX "quotation_follow_ups_remind_at_is_completed_idx" ON "quotation_follow_ups"("remind_at", "is_completed");

-- CreateIndex
CREATE UNIQUE INDEX "approval_policies_code_key" ON "approval_policies"("code");

-- CreateIndex
CREATE INDEX "approval_policies_entity_type_is_active_priority_idx" ON "approval_policies"("entity_type", "is_active", "priority");

-- CreateIndex
CREATE INDEX "approval_policy_steps_role_id_idx" ON "approval_policy_steps"("role_id");

-- CreateIndex
CREATE UNIQUE INDEX "approval_policy_steps_policy_id_step_order_key" ON "approval_policy_steps"("policy_id", "step_order");

-- CreateIndex
CREATE INDEX "approval_requests_entity_type_status_idx" ON "approval_requests"("entity_type", "status");

-- CreateIndex
CREATE INDEX "approval_requests_requested_by_id_idx" ON "approval_requests"("requested_by_id");

-- CreateIndex
CREATE INDEX "approval_request_steps_required_role_id_status_idx" ON "approval_request_steps"("required_role_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "approval_request_steps_approval_request_id_step_order_key" ON "approval_request_steps"("approval_request_id", "step_order");

-- CreateIndex
CREATE INDEX "approval_actions_approval_request_id_step_order_idx" ON "approval_actions"("approval_request_id", "step_order");

-- CreateIndex
CREATE INDEX "approval_actions_actor_id_idx" ON "approval_actions"("actor_id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_booking_no_key" ON "bookings"("booking_no");

-- CreateIndex
CREATE INDEX "bookings_customer_id_status_idx" ON "bookings"("customer_id", "status");

-- CreateIndex
CREATE INDEX "bookings_quotation_version_id_idx" ON "bookings"("quotation_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_job_no_key" ON "jobs"("job_no");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_booking_id_key" ON "jobs"("booking_id");

-- CreateIndex
CREATE INDEX "jobs_customer_id_closure_status_idx" ON "jobs"("customer_id", "closure_status");

-- CreateIndex
CREATE INDEX "jobs_operational_status_assigned_to_id_idx" ON "jobs"("operational_status", "assigned_to_id");

-- CreateIndex
CREATE INDEX "jobs_is_credit_hold_idx" ON "jobs"("is_credit_hold");

-- CreateIndex
CREATE INDEX "job_budget_lines_job_id_idx" ON "job_budget_lines"("job_id");

-- CreateIndex
CREATE INDEX "carrier_bookings_job_id_status_idx" ON "carrier_bookings"("job_id", "status");

-- CreateIndex
CREATE INDEX "carrier_bookings_carrier_booking_ref_idx" ON "carrier_bookings"("carrier_booking_ref");

-- CreateIndex
CREATE INDEX "job_transports_job_id_idx" ON "job_transports"("job_id");

-- CreateIndex
CREATE INDEX "job_additional_costs_job_id_idx" ON "job_additional_costs"("job_id");

-- CreateIndex
CREATE INDEX "customer_credit_checks_customer_id_created_at_idx" ON "customer_credit_checks"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "customer_credit_checks_job_id_idx" ON "customer_credit_checks"("job_id");

-- CreateIndex
CREATE INDEX "customer_credit_check_lines_credit_check_id_idx" ON "customer_credit_check_lines"("credit_check_id");

-- CreateIndex
CREATE INDEX "customer_credit_check_fx_legs_exchange_rate_id_idx" ON "customer_credit_check_fx_legs"("exchange_rate_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_credit_check_fx_legs_credit_check_line_id_leg_orde_key" ON "customer_credit_check_fx_legs"("credit_check_line_id", "leg_order");

-- CreateIndex
CREATE UNIQUE INDEX "credit_hold_releases_approval_request_id_key" ON "credit_hold_releases"("approval_request_id");

-- CreateIndex
CREATE INDEX "credit_hold_releases_job_id_idx" ON "credit_hold_releases"("job_id");

-- CreateIndex
CREATE INDEX "credit_hold_releases_customer_id_idx" ON "credit_hold_releases"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "job_reopen_logs_approval_request_id_key" ON "job_reopen_logs"("approval_request_id");

-- CreateIndex
CREATE INDEX "job_reopen_logs_job_id_reopened_at_idx" ON "job_reopen_logs"("job_id", "reopened_at");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_country_id_fkey" FOREIGN KEY ("country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_state_id_fkey" FOREIGN KEY ("state_id") REFERENCES "states"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_city_id_fkey" FOREIGN KEY ("city_id") REFERENCES "cities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_email_logs" ADD CONSTRAINT "lead_email_logs_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_email_logs" ADD CONSTRAINT "lead_email_logs_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_email_logs" ADD CONSTRAINT "lead_email_logs_internal_user_id_fkey" FOREIGN KEY ("internal_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_email_logs" ADD CONSTRAINT "lead_email_logs_notification_template_id_fkey" FOREIGN KEY ("notification_template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_incoterm_id_fkey" FOREIGN KEY ("incoterm_id") REFERENCES "incoterms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_enquiries" ADD CONSTRAINT "sales_enquiries_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_requests" ADD CONSTRAINT "vendor_rate_requests_enquiry_id_fkey" FOREIGN KEY ("enquiry_id") REFERENCES "sales_enquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_requests" ADD CONSTRAINT "vendor_rate_requests_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_requests" ADD CONSTRAINT "vendor_rate_requests_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_requests" ADD CONSTRAINT "vendor_rate_requests_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_items" ADD CONSTRAINT "vendor_rate_request_items_rate_request_id_fkey" FOREIGN KEY ("rate_request_id") REFERENCES "vendor_rate_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_items" ADD CONSTRAINT "vendor_rate_request_items_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_items" ADD CONSTRAINT "vendor_rate_request_items_container_type_id_fkey" FOREIGN KEY ("container_type_id") REFERENCES "container_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_recipients" ADD CONSTRAINT "vendor_rate_request_recipients_rate_request_id_fkey" FOREIGN KEY ("rate_request_id") REFERENCES "vendor_rate_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_recipients" ADD CONSTRAINT "vendor_rate_request_recipients_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_recipients" ADD CONSTRAINT "vendor_rate_request_recipients_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_responses" ADD CONSTRAINT "vendor_rate_responses_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "vendor_rate_request_recipients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_responses" ADD CONSTRAINT "vendor_rate_responses_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_responses" ADD CONSTRAINT "vendor_rate_responses_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_response_lines" ADD CONSTRAINT "vendor_rate_response_lines_rate_response_id_fkey" FOREIGN KEY ("rate_response_id") REFERENCES "vendor_rate_responses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_response_lines" ADD CONSTRAINT "vendor_rate_response_lines_rate_request_item_id_fkey" FOREIGN KEY ("rate_request_item_id") REFERENCES "vendor_rate_request_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_response_lines" ADD CONSTRAINT "vendor_rate_response_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_response_lines" ADD CONSTRAINT "vendor_rate_response_lines_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costings" ADD CONSTRAINT "costings_enquiry_id_fkey" FOREIGN KEY ("enquiry_id") REFERENCES "sales_enquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costings" ADD CONSTRAINT "costings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costings" ADD CONSTRAINT "costings_current_version_id_id_fkey" FOREIGN KEY ("current_version_id", "id") REFERENCES "costing_versions"("id", "costing_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_versions" ADD CONSTRAINT "costing_versions_costing_id_fkey" FOREIGN KEY ("costing_id") REFERENCES "costings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_versions" ADD CONSTRAINT "costing_versions_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_versions" ADD CONSTRAINT "costing_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_versions" ADD CONSTRAINT "costing_versions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_lines" ADD CONSTRAINT "costing_lines_costing_version_id_fkey" FOREIGN KEY ("costing_version_id") REFERENCES "costing_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_lines" ADD CONSTRAINT "costing_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_lines" ADD CONSTRAINT "costing_lines_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_lines" ADD CONSTRAINT "costing_lines_vendor_rate_response_line_id_fkey" FOREIGN KEY ("vendor_rate_response_line_id") REFERENCES "vendor_rate_response_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "costing_lines" ADD CONSTRAINT "costing_lines_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_enquiry_id_fkey" FOREIGN KEY ("enquiry_id") REFERENCES "sales_enquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_current_version_id_id_fkey" FOREIGN KEY ("current_version_id", "id") REFERENCES "quotation_versions"("id", "quotation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_approved_version_id_id_fkey" FOREIGN KEY ("approved_version_id", "id") REFERENCES "quotation_versions"("id", "quotation_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_costing_version_id_fkey" FOREIGN KEY ("costing_version_id") REFERENCES "costing_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_document_template_id_fkey" FOREIGN KEY ("document_template_id") REFERENCES "document_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_versions" ADD CONSTRAINT "quotation_versions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_quotation_version_id_fkey" FOREIGN KEY ("quotation_version_id") REFERENCES "quotation_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_lines" ADD CONSTRAINT "quotation_lines_tax_type_id_fkey" FOREIGN KEY ("tax_type_id") REFERENCES "tax_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_follow_ups" ADD CONSTRAINT "quotation_follow_ups_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quotation_follow_ups" ADD CONSTRAINT "quotation_follow_ups_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "approval_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_policy_steps" ADD CONSTRAINT "approval_policy_steps_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "approval_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_costing_version_id_fkey" FOREIGN KEY ("costing_version_id") REFERENCES "costing_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_quotation_version_id_fkey" FOREIGN KEY ("quotation_version_id") REFERENCES "quotation_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_request_steps" ADD CONSTRAINT "approval_request_steps_approval_request_id_fkey" FOREIGN KEY ("approval_request_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_request_steps" ADD CONSTRAINT "approval_request_steps_required_role_id_fkey" FOREIGN KEY ("required_role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_request_steps" ADD CONSTRAINT "approval_request_steps_acted_by_id_fkey" FOREIGN KEY ("acted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_approval_request_id_fkey" FOREIGN KEY ("approval_request_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_actions" ADD CONSTRAINT "approval_actions_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_quotation_version_id_fkey" FOREIGN KEY ("quotation_version_id") REFERENCES "quotation_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_incoterm_id_fkey" FOREIGN KEY ("incoterm_id") REFERENCES "incoterms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_budget_lines" ADD CONSTRAINT "job_budget_lines_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_bookings" ADD CONSTRAINT "carrier_bookings_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_bookings" ADD CONSTRAINT "carrier_bookings_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "carriers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_bookings" ADD CONSTRAINT "carrier_bookings_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carrier_bookings" ADD CONSTRAINT "carrier_bookings_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_transports" ADD CONSTRAINT "job_transports_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_transports" ADD CONSTRAINT "job_transports_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_transports" ADD CONSTRAINT "job_transports_container_type_id_fkey" FOREIGN KEY ("container_type_id") REFERENCES "container_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_transports" ADD CONSTRAINT "job_transports_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_additional_costs" ADD CONSTRAINT "job_additional_costs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_additional_costs" ADD CONSTRAINT "job_additional_costs_charge_code_id_fkey" FOREIGN KEY ("charge_code_id") REFERENCES "charge_codes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_additional_costs" ADD CONSTRAINT "job_additional_costs_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_additional_costs" ADD CONSTRAINT "job_additional_costs_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_additional_costs" ADD CONSTRAINT "job_additional_costs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_checks" ADD CONSTRAINT "customer_credit_checks_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_checks" ADD CONSTRAINT "customer_credit_checks_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_checks" ADD CONSTRAINT "customer_credit_checks_currency_id_fkey" FOREIGN KEY ("currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_checks" ADD CONSTRAINT "customer_credit_checks_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_lines" ADD CONSTRAINT "customer_credit_check_lines_credit_check_id_fkey" FOREIGN KEY ("credit_check_id") REFERENCES "customer_credit_checks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_lines" ADD CONSTRAINT "customer_credit_check_lines_source_job_id_fkey" FOREIGN KEY ("source_job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_lines" ADD CONSTRAINT "customer_credit_check_lines_original_currency_id_fkey" FOREIGN KEY ("original_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_lines" ADD CONSTRAINT "customer_credit_check_lines_target_currency_id_fkey" FOREIGN KEY ("target_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_fx_legs" ADD CONSTRAINT "customer_credit_check_fx_legs_credit_check_line_id_fkey" FOREIGN KEY ("credit_check_line_id") REFERENCES "customer_credit_check_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_fx_legs" ADD CONSTRAINT "customer_credit_check_fx_legs_exchange_rate_id_fkey" FOREIGN KEY ("exchange_rate_id") REFERENCES "exchange_rates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_fx_legs" ADD CONSTRAINT "customer_credit_check_fx_legs_from_currency_id_fkey" FOREIGN KEY ("from_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_credit_check_fx_legs" ADD CONSTRAINT "customer_credit_check_fx_legs_to_currency_id_fkey" FOREIGN KEY ("to_currency_id") REFERENCES "currencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_hold_releases" ADD CONSTRAINT "credit_hold_releases_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_hold_releases" ADD CONSTRAINT "credit_hold_releases_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_hold_releases" ADD CONSTRAINT "credit_hold_releases_approval_request_id_fkey" FOREIGN KEY ("approval_request_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "credit_hold_releases" ADD CONSTRAINT "credit_hold_releases_released_by_id_fkey" FOREIGN KEY ("released_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_reopen_logs" ADD CONSTRAINT "job_reopen_logs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_reopen_logs" ADD CONSTRAINT "job_reopen_logs_approval_request_id_fkey" FOREIGN KEY ("approval_request_id") REFERENCES "approval_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_reopen_logs" ADD CONSTRAINT "job_reopen_logs_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_reopen_logs" ADD CONSTRAINT "job_reopen_logs_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_reopen_logs" ADD CONSTRAINT "job_reopen_logs_reopened_by_id_fkey" FOREIGN KEY ("reopened_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================================
-- Phase 2A PostgreSQL-specific Sequences, CHECK Constraints, and Partial Indexes
-- ============================================================================

-- Sequence for atomic job_no generation (JOB-YYYYMM-NNNNN)
CREATE SEQUENCE IF NOT EXISTS "job_no_seq" START WITH 1 INCREMENT BY 1;

-- Leads: location hierarchy integrity
ALTER TABLE "leads"
  ADD CONSTRAINT "chk_leads_city_requires_state"
    CHECK ("city_id" IS NULL OR "state_id" IS NOT NULL),
  ADD CONSTRAINT "chk_leads_state_requires_country"
    CHECK ("state_id" IS NULL OR "country_id" IS NOT NULL);

-- LeadEmailLog: single recipient target (either external agent or internal user, never both or neither)
ALTER TABLE "lead_email_logs"
  ADD CONSTRAINT "chk_lead_email_logs_single_recipient_target"
    CHECK (
      ("agent_id" IS NOT NULL AND "internal_user_id" IS NULL)
      OR ("agent_id" IS NULL AND "internal_user_id" IS NOT NULL)
    );

-- SalesEnquiry: partial unique index on lead_id when present
CREATE UNIQUE INDEX "uq_sales_enquiries_lead"
  ON "sales_enquiries"("lead_id")
  WHERE "lead_id" IS NOT NULL;

-- VendorRateRequestItem: positive quantity and line_no >= 1
ALTER TABLE "vendor_rate_request_items"
  ADD CONSTRAINT "chk_rate_request_items_positive_qty"
    CHECK ("quantity" > 0),
  ADD CONSTRAINT "chk_rate_request_items_line_no"
    CHECK ("line_no" >= 1);

-- VendorRateRequestRecipient: exactly one of vendor_id or agent_id + partial unique indexes per request
ALTER TABLE "vendor_rate_request_recipients"
  ADD CONSTRAINT "chk_rate_recipients_vendor_or_agent"
    CHECK (
      ("vendor_id" IS NOT NULL AND "agent_id" IS NULL)
      OR ("vendor_id" IS NULL AND "agent_id" IS NOT NULL)
    );

CREATE UNIQUE INDEX "uq_rate_recipients_vendor"
  ON "vendor_rate_request_recipients"("rate_request_id", "vendor_id")
  WHERE "vendor_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_rate_recipients_agent"
  ON "vendor_rate_request_recipients"("rate_request_id", "agent_id")
  WHERE "agent_id" IS NOT NULL;

-- VendorRateResponse: positive FX, non-negative total, revision >= 1
ALTER TABLE "vendor_rate_responses"
  ADD CONSTRAINT "chk_rate_responses_positive_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_rate_responses_non_negative_total"
    CHECK ("total_quoted_amount" >= 0),
  ADD CONSTRAINT "chk_rate_responses_revision"
    CHECK ("revision_no" >= 1);

-- VendorRateResponseLine: non-negative amount and at most one selected rate per request item
ALTER TABLE "vendor_rate_response_lines"
  ADD CONSTRAINT "chk_rate_response_lines_non_negative"
    CHECK ("amount" >= 0);

CREATE UNIQUE INDEX "uq_selected_rate_per_request_item"
  ON "vendor_rate_response_lines"("rate_request_item_id")
  WHERE "is_selected" = true;

-- CostingVersion & CostingLine
ALTER TABLE "costing_versions"
  ADD CONSTRAINT "chk_costing_versions_no"
    CHECK ("version_no" >= 1),
  ADD CONSTRAINT "chk_costing_versions_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_costing_versions_amounts"
    CHECK ("total_buying" >= 0 AND "total_selling" >= 0);

ALTER TABLE "costing_lines"
  ADD CONSTRAINT "chk_costing_lines_no"
    CHECK ("line_no" >= 1),
  ADD CONSTRAINT "chk_costing_lines_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_costing_lines_rates"
    CHECK ("buying_rate" >= 0 AND "selling_rate" >= 0);

-- QuotationVersion & QuotationLine
ALTER TABLE "quotation_versions"
  ADD CONSTRAINT "chk_quotation_versions_no"
    CHECK ("version_no" >= 1),
  ADD CONSTRAINT "chk_quotation_versions_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_quotation_versions_amounts"
    CHECK ("subtotal" >= 0 AND "tax_total" >= 0 AND "total_amount" >= 0);

ALTER TABLE "quotation_lines"
  ADD CONSTRAINT "chk_quotation_lines_no"
    CHECK ("line_no" >= 1),
  ADD CONSTRAINT "chk_quotation_lines_qty"
    CHECK ("quantity" > 0),
  ADD CONSTRAINT "chk_quotation_lines_amounts"
    CHECK ("unit_price" >= 0 AND "tax_amount" >= 0 AND "line_total" >= 0),
  ADD CONSTRAINT "chk_quotation_lines_tax_pct"
    CHECK ("tax_percentage_snapshot" IS NULL OR ("tax_percentage_snapshot" >= 0 AND "tax_percentage_snapshot" <= 100));

-- ApprovalPolicies, PolicySteps, Requests, RequestSteps, Actions
ALTER TABLE "approval_policies"
  ADD CONSTRAINT "chk_approval_policies_amount_range"
    CHECK ("min_amount" IS NULL OR "max_amount" IS NULL OR "max_amount" >= "min_amount");

ALTER TABLE "approval_policy_steps"
  ADD CONSTRAINT "chk_approval_policy_steps_order"
    CHECK ("step_order" >= 1);

ALTER TABLE "approval_requests"
  ADD CONSTRAINT "chk_approval_requests_steps"
    CHECK ("current_step" >= 1 AND "total_steps" >= 1),
  ADD CONSTRAINT "chk_approval_requests_typed_target"
    CHECK (
      (
        ("costing_version_id" IS NOT NULL)::int +
        ("quotation_version_id" IS NOT NULL)::int +
        ("job_id" IS NOT NULL)::int
      ) = 1
      AND (
        ("entity_type" = 'COSTING_VERSION' AND "costing_version_id" IS NOT NULL)
        OR ("entity_type" = 'QUOTATION_VERSION' AND "quotation_version_id" IS NOT NULL)
        OR ("entity_type" IN ('JOB_CREDIT_HOLD', 'JOB_REOPEN') AND "job_id" IS NOT NULL)
      )
    );

ALTER TABLE "approval_request_steps"
  ADD CONSTRAINT "chk_approval_request_steps_order"
    CHECK ("step_order" >= 1);

ALTER TABLE "approval_actions"
  ADD CONSTRAINT "chk_approval_actions_order"
    CHECK ("step_order" >= 1);

CREATE UNIQUE INDEX "uq_approval_actions_step_decision"
  ON "approval_actions"("approval_request_id", "step_order")
  WHERE "action" IN ('APPROVED', 'REJECTED', 'SKIPPED');

CREATE UNIQUE INDEX "uq_approval_requests_pending_costing"
  ON "approval_requests"("costing_version_id")
  WHERE "status" = 'PENDING' AND "costing_version_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_approval_requests_pending_quotation"
  ON "approval_requests"("quotation_version_id")
  WHERE "status" = 'PENDING' AND "quotation_version_id" IS NOT NULL;

CREATE UNIQUE INDEX "uq_approval_requests_pending_job"
  ON "approval_requests"("job_id", "entity_type")
  WHERE "status" = 'PENDING' AND "job_id" IS NOT NULL;

-- Booking: at most one CONFIRMED booking per quotation version
CREATE UNIQUE INDEX "uq_bookings_active_quotation_version"
  ON "bookings"("quotation_version_id")
  WHERE "status" = 'CONFIRMED';

-- Job & JobBudgetLine & CarrierBooking & JobAdditionalCost
ALTER TABLE "jobs"
  ADD CONSTRAINT "chk_jobs_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_jobs_budgets"
    CHECK ("budget_revenue_total" >= 0 AND "budget_cost_total" >= 0);

ALTER TABLE "job_budget_lines"
  ADD CONSTRAINT "chk_job_budget_lines_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_job_budget_lines_amounts"
    CHECK ("budget_cost" >= 0 AND "budget_revenue" >= 0);

ALTER TABLE "carrier_bookings"
  ADD CONSTRAINT "chk_carrier_bookings_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_carrier_bookings_cost"
    CHECK ("committed_cost" >= 0);

ALTER TABLE "job_additional_costs"
  ADD CONSTRAINT "chk_job_additional_costs_fx"
    CHECK ("exchange_rate_snapshot" > 0),
  ADD CONSTRAINT "chk_job_additional_costs_amount"
    CHECK ("amount" > 0),
  ADD CONSTRAINT "chk_job_additional_costs_reason"
    CHECK (LENGTH(TRIM("reason")) > 0);

-- Credit Checks, Lines, and FX Legs
ALTER TABLE "customer_credit_checks"
  ADD CONSTRAINT "chk_credit_checks_amounts"
    CHECK (
      "open_invoices_amount" >= 0
      AND "unbilled_jobs_amount" >= 0
      AND "new_job_budget_amount" >= 0
      AND "credit_limit_snapshot" >= 0
    );

ALTER TABLE "customer_credit_check_lines"
  ADD CONSTRAINT "chk_credit_check_lines_amounts"
    CHECK (
      "original_amount" >= 0
      AND "converted_amount" >= 0
      AND "final_applied_rate" > 0
      AND "rounding_scale" >= 0
      AND "rounding_scale" <= 6
    ),
  ADD CONSTRAINT "chk_credit_check_lines_source_ref"
    CHECK (
      ("source_type" = 'OPEN_AR_INVOICE' AND "source_ar_invoice_id" IS NOT NULL)
      OR ("source_type" IN ('UNBILLED_JOB', 'NEW_JOB') AND "source_job_id" IS NOT NULL)
    );

ALTER TABLE "customer_credit_check_fx_legs"
  ADD CONSTRAINT "chk_credit_fx_legs_order"
    CHECK ("leg_order" IN (1, 2)),
  ADD CONSTRAINT "chk_credit_fx_legs_rates"
    CHECK ("stored_rate" > 0 AND "effective_rate" > 0),
  ADD CONSTRAINT "chk_credit_fx_legs_distinct_currencies"
    CHECK ("from_currency_id" <> "to_currency_id");

-- Credit Hold Releases & Job Reopen Logs
ALTER TABLE "credit_hold_releases"
  ADD CONSTRAINT "chk_credit_hold_releases_reason"
    CHECK (LENGTH(TRIM("reason")) > 0),
  ADD CONSTRAINT "chk_credit_hold_releases_type_ref"
    CHECK (
      ("release_type" = 'MANAGEMENT_APPROVAL' AND "approval_request_id" IS NOT NULL)
      OR ("release_type" = 'ADVANCE_PAYMENT' AND "payment_reference" IS NOT NULL AND LENGTH(TRIM("payment_reference")) > 0)
    );

ALTER TABLE "job_reopen_logs"
  ADD CONSTRAINT "chk_job_reopen_logs_reason"
    CHECK (LENGTH(TRIM("reason")) > 0);
