-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('DRAFT', 'PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "DocumentVersionStatus" AS ENUM ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ChecklistItemStatus" AS ENUM ('PENDING', 'SATISFIED', 'WAIVED');

-- CreateEnum
CREATE TYPE "ChecklistWaiverStatus" AS ENUM ('NONE', 'PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ChecklistWaiverAction" AS ENUM ('REQUESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "MilestoneStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MilestoneChangeType" AS ENUM ('CREATED', 'UPDATED', 'COMPLETED', 'CORRECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PodStatus" AS ENUM ('PENDING_VERIFICATION', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PodVerificationAction" AS ENUM ('SUBMITTED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CustomerNotificationEventType" AS ENUM ('MILESTONE_UPDATED', 'POD_UPLOADED', 'POD_VERIFIED');

-- AlterEnum
ALTER TYPE "NotificationDeliveryStatus" ADD VALUE 'SKIPPED_NO_RECIPIENT';

-- CreateTable
CREATE TABLE "document_checklist_rules" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "document_type" VARCHAR(80) NOT NULL,
    "mode" "TransportMode",
    "destination_country_id" UUID,
    "destination_port_id" UUID,
    "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
    "allow_waiver" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_checklist_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documents" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "document_type" VARCHAR(80) NOT NULL,
    "document_template_id" UUID,
    "title" VARCHAR(200) NOT NULL,
    "current_version_id" UUID,
    "status" "DocumentStatus" NOT NULL DEFAULT 'DRAFT',
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_versions" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "storage_provider" VARCHAR(40) NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "mime_type" VARCHAR(120) NOT NULL,
    "file_size_bytes" BIGINT NOT NULL,
    "checksum_sha256" CHAR(64) NOT NULL,
    "status" "DocumentVersionStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "rejection_reason" TEXT,
    "verified_by_id" UUID,
    "verified_at" TIMESTAMP(3),
    "uploaded_by_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "superseded_at" TIMESTAMP(3),

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_document_checklists" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "checklist_rule_id" UUID,
    "document_type" VARCHAR(80) NOT NULL,
    "is_mandatory" BOOLEAN NOT NULL DEFAULT true,
    "allow_waiver" BOOLEAN NOT NULL DEFAULT false,
    "status" "ChecklistItemStatus" NOT NULL DEFAULT 'PENDING',
    "satisfied_document_id" UUID,
    "waiver_status" "ChecklistWaiverStatus" NOT NULL DEFAULT 'NONE',
    "waiver_reason" TEXT,
    "waiver_decision_reason" TEXT,
    "waiver_requested_by_id" UUID,
    "waiver_requested_at" TIMESTAMP(3),
    "waiver_approved_by_id" UUID,
    "waiver_approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_document_checklists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_document_waiver_logs" (
    "id" UUID NOT NULL,
    "checklist_item_id" UUID NOT NULL,
    "action" "ChecklistWaiverAction" NOT NULL,
    "acted_by_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "acted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_document_waiver_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "milestone_types" (
    "id" UUID NOT NULL,
    "code" VARCHAR(50) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "mode" "TransportMode",
    "default_sequence" INTEGER NOT NULL,
    "allow_multiple" BOOLEAN NOT NULL DEFAULT false,
    "is_mandatory_for_closure" BOOLEAN NOT NULL DEFAULT false,
    "notify_customer_by_default" BOOLEAN NOT NULL DEFAULT false,
    "notification_template_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "milestone_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_milestones" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "milestone_type_id" UUID NOT NULL,
    "occurrence_no" INTEGER NOT NULL DEFAULT 1,
    "sequence_no" INTEGER NOT NULL,
    "status" "MilestoneStatus" NOT NULL DEFAULT 'PENDING',
    "expected_at" TIMESTAMP(3),
    "actual_at" TIMESTAMP(3),
    "location" VARCHAR(200),
    "remarks" TEXT,
    "is_mandatory" BOOLEAN NOT NULL DEFAULT false,
    "notify_customer" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "job_milestones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "job_milestone_history" (
    "id" UUID NOT NULL,
    "job_milestone_id" UUID NOT NULL,
    "change_type" "MilestoneChangeType" NOT NULL,
    "previous_values" JSONB,
    "new_values" JSONB NOT NULL,
    "reason" TEXT,
    "changed_by_id" UUID NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "job_milestone_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proof_of_deliveries" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "document_version_id" UUID NOT NULL,
    "status" "PodStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "uploaded_by_id" UUID NOT NULL,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verified_by_id" UUID,
    "verified_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "remarks" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proof_of_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pod_verification_history" (
    "id" UUID NOT NULL,
    "proof_of_delivery_id" UUID NOT NULL,
    "document_version_id" UUID NOT NULL,
    "action" "PodVerificationAction" NOT NULL,
    "from_status" "PodStatus",
    "to_status" "PodStatus" NOT NULL,
    "reason" TEXT,
    "acted_by_id" UUID NOT NULL,
    "acted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pod_verification_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_notifications" (
    "id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "event_type" "CustomerNotificationEventType" NOT NULL,
    "notification_template_id" UUID,
    "job_milestone_id" UUID,
    "proof_of_delivery_id" UUID,
    "recipient_name" VARCHAR(150),
    "recipient_email" VARCHAR(255),
    "skip_reason" VARCHAR(120),
    "subject_snapshot" VARCHAR(500) NOT NULL,
    "payload_snapshot" JSONB NOT NULL,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "delivery_status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "max_retries" INTEGER NOT NULL DEFAULT 5,
    "next_retry_at" TIMESTAMP(3),
    "claimed_at" TIMESTAMP(3),
    "claimed_by" VARCHAR(120),
    "lease_expires_at" TIMESTAMP(3),
    "last_error" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_delivery_attempts" (
    "id" UUID NOT NULL,
    "customer_notification_id" UUID NOT NULL,
    "attempt_no" INTEGER NOT NULL,
    "status" "NotificationDeliveryStatus" NOT NULL,
    "provider_message_id" VARCHAR(255),
    "smtp_response" TEXT,
    "error_message" TEXT,
    "attempted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_delivery_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_checklist_rules_code_key" ON "document_checklist_rules"("code");

-- CreateIndex
CREATE INDEX "document_checklist_rules_document_type_is_active_idx" ON "document_checklist_rules"("document_type", "is_active");

-- CreateIndex
CREATE INDEX "document_checklist_rules_mode_destination_country_id_destin_idx" ON "document_checklist_rules"("mode", "destination_country_id", "destination_port_id", "is_active");

-- CreateIndex
CREATE INDEX "documents_job_id_document_type_idx" ON "documents"("job_id", "document_type");

-- CreateIndex
CREATE INDEX "documents_job_id_status_is_archived_idx" ON "documents"("job_id", "status", "is_archived");

-- CreateIndex
CREATE UNIQUE INDEX "documents_id_job_id_key" ON "documents"("id", "job_id");

-- CreateIndex
CREATE UNIQUE INDEX "documents_current_version_id_id_key" ON "documents"("current_version_id", "id");

-- CreateIndex
CREATE INDEX "document_versions_document_id_status_idx" ON "document_versions"("document_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_document_id_version_no_key" ON "document_versions"("document_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_id_document_id_key" ON "document_versions"("id", "document_id");

-- CreateIndex
CREATE INDEX "job_document_checklists_job_id_is_mandatory_status_idx" ON "job_document_checklists"("job_id", "is_mandatory", "status");

-- CreateIndex
CREATE UNIQUE INDEX "job_document_checklists_job_id_document_type_key" ON "job_document_checklists"("job_id", "document_type");

-- CreateIndex
CREATE INDEX "job_document_waiver_logs_checklist_item_id_acted_at_idx" ON "job_document_waiver_logs"("checklist_item_id", "acted_at");

-- CreateIndex
CREATE INDEX "job_document_waiver_logs_acted_by_id_idx" ON "job_document_waiver_logs"("acted_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "milestone_types_code_key" ON "milestone_types"("code");

-- CreateIndex
CREATE INDEX "milestone_types_mode_is_active_default_sequence_idx" ON "milestone_types"("mode", "is_active", "default_sequence");

-- CreateIndex
CREATE INDEX "job_milestones_job_id_status_sequence_no_idx" ON "job_milestones"("job_id", "status", "sequence_no");

-- CreateIndex
CREATE INDEX "job_milestones_job_id_milestone_type_id_idx" ON "job_milestones"("job_id", "milestone_type_id");

-- CreateIndex
CREATE INDEX "job_milestone_history_job_milestone_id_changed_at_idx" ON "job_milestone_history"("job_milestone_id", "changed_at");

-- CreateIndex
CREATE INDEX "job_milestone_history_changed_by_id_idx" ON "job_milestone_history"("changed_by_id");

-- CreateIndex
CREATE INDEX "proof_of_deliveries_job_id_status_idx" ON "proof_of_deliveries"("job_id", "status");

-- CreateIndex
CREATE INDEX "proof_of_deliveries_document_id_document_version_id_idx" ON "proof_of_deliveries"("document_id", "document_version_id");

-- CreateIndex
CREATE INDEX "pod_verification_history_proof_of_delivery_id_acted_at_idx" ON "pod_verification_history"("proof_of_delivery_id", "acted_at");

-- CreateIndex
CREATE INDEX "pod_verification_history_acted_by_id_idx" ON "pod_verification_history"("acted_by_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_notifications_idempotency_key_key" ON "customer_notifications"("idempotency_key");

-- CreateIndex
CREATE INDEX "customer_notifications_job_id_event_type_idx" ON "customer_notifications"("job_id", "event_type");

-- CreateIndex
CREATE INDEX "customer_notifications_delivery_status_next_retry_at_lease__idx" ON "customer_notifications"("delivery_status", "next_retry_at", "lease_expires_at");

-- CreateIndex
CREATE INDEX "customer_notifications_customer_id_created_at_idx" ON "customer_notifications"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_delivery_attempts_customer_notification_id_att_idx" ON "notification_delivery_attempts"("customer_notification_id", "attempted_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_delivery_attempts_customer_notification_id_att_key" ON "notification_delivery_attempts"("customer_notification_id", "attempt_no");

-- AddForeignKey
ALTER TABLE "document_checklist_rules" ADD CONSTRAINT "document_checklist_rules_destination_country_id_fkey" FOREIGN KEY ("destination_country_id") REFERENCES "countries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_checklist_rules" ADD CONSTRAINT "document_checklist_rules_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_checklist_rules" ADD CONSTRAINT "document_checklist_rules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_document_template_id_fkey" FOREIGN KEY ("document_template_id") REFERENCES "document_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_current_version_id_id_fkey" FOREIGN KEY ("current_version_id", "id") REFERENCES "document_versions"("id", "document_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_checklists" ADD CONSTRAINT "job_document_checklists_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_checklists" ADD CONSTRAINT "job_document_checklists_checklist_rule_id_fkey" FOREIGN KEY ("checklist_rule_id") REFERENCES "document_checklist_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_checklists" ADD CONSTRAINT "job_document_checklists_satisfied_document_id_job_id_fkey" FOREIGN KEY ("satisfied_document_id", "job_id") REFERENCES "documents"("id", "job_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_checklists" ADD CONSTRAINT "job_document_checklists_waiver_requested_by_id_fkey" FOREIGN KEY ("waiver_requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_checklists" ADD CONSTRAINT "job_document_checklists_waiver_approved_by_id_fkey" FOREIGN KEY ("waiver_approved_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_waiver_logs" ADD CONSTRAINT "job_document_waiver_logs_checklist_item_id_fkey" FOREIGN KEY ("checklist_item_id") REFERENCES "job_document_checklists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_document_waiver_logs" ADD CONSTRAINT "job_document_waiver_logs_acted_by_id_fkey" FOREIGN KEY ("acted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "milestone_types" ADD CONSTRAINT "milestone_types_notification_template_id_fkey" FOREIGN KEY ("notification_template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestones" ADD CONSTRAINT "job_milestones_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestones" ADD CONSTRAINT "job_milestones_milestone_type_id_fkey" FOREIGN KEY ("milestone_type_id") REFERENCES "milestone_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestones" ADD CONSTRAINT "job_milestones_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestones" ADD CONSTRAINT "job_milestones_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestone_history" ADD CONSTRAINT "job_milestone_history_job_milestone_id_fkey" FOREIGN KEY ("job_milestone_id") REFERENCES "job_milestones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_milestone_history" ADD CONSTRAINT "job_milestone_history_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_deliveries" ADD CONSTRAINT "proof_of_deliveries_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_deliveries" ADD CONSTRAINT "proof_of_deliveries_document_id_job_id_fkey" FOREIGN KEY ("document_id", "job_id") REFERENCES "documents"("id", "job_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_deliveries" ADD CONSTRAINT "proof_of_deliveries_document_version_id_document_id_fkey" FOREIGN KEY ("document_version_id", "document_id") REFERENCES "document_versions"("id", "document_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_deliveries" ADD CONSTRAINT "proof_of_deliveries_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proof_of_deliveries" ADD CONSTRAINT "proof_of_deliveries_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_verification_history" ADD CONSTRAINT "pod_verification_history_proof_of_delivery_id_fkey" FOREIGN KEY ("proof_of_delivery_id") REFERENCES "proof_of_deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_verification_history" ADD CONSTRAINT "pod_verification_history_document_version_id_fkey" FOREIGN KEY ("document_version_id") REFERENCES "document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pod_verification_history" ADD CONSTRAINT "pod_verification_history_acted_by_id_fkey" FOREIGN KEY ("acted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_notification_template_id_fkey" FOREIGN KEY ("notification_template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_job_milestone_id_fkey" FOREIGN KEY ("job_milestone_id") REFERENCES "job_milestones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_proof_of_delivery_id_fkey" FOREIGN KEY ("proof_of_delivery_id") REFERENCES "proof_of_deliveries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notifications" ADD CONSTRAINT "customer_notifications_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_delivery_attempts" ADD CONSTRAINT "notification_delivery_attempts_customer_notification_id_fkey" FOREIGN KEY ("customer_notification_id") REFERENCES "customer_notifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================
-- Phase 2B PostgreSQL-specific CHECK Constraints and Partial/Expression Indexes
-- ============================================================================

-- DocumentChecklistRule: unique active rule per (document_type, mode, country, port) specificity
CREATE UNIQUE INDEX "uq_doc_checklist_rules_scope"
ON "document_checklist_rules"(
    "document_type",
    "mode",
    "destination_country_id",
    "destination_port_id"
)
NULLS NOT DISTINCT
WHERE "is_active" = true;

-- DocumentVersion: immutable file metadata & rejection integrity
ALTER TABLE "document_versions"
  ADD CONSTRAINT "chk_document_versions_no"
    CHECK ("version_no" >= 1),
  ADD CONSTRAINT "chk_document_versions_file_size"
    CHECK ("file_size_bytes" > 0),
  ADD CONSTRAINT "chk_document_versions_storage_key"
    CHECK (LENGTH(TRIM("storage_key")) > 0),
  ADD CONSTRAINT "chk_document_versions_checksum_sha256"
    CHECK ("checksum_sha256" ~ '^[0-9a-fA-F]{64}$'),
  ADD CONSTRAINT "chk_document_versions_rejected_reason"
    CHECK ("status" <> 'REJECTED' OR ("rejection_reason" IS NOT NULL AND LENGTH(TRIM("rejection_reason")) > 0)),
  ADD CONSTRAINT "chk_document_versions_verified_audit"
    CHECK ("status" <> 'VERIFIED' OR ("verified_by_id" IS NOT NULL AND "verified_at" IS NOT NULL));

-- JobDocumentChecklist: SATISFIED requires document; WAIVED requires maker-checker approval & reason
ALTER TABLE "job_document_checklists"
  ADD CONSTRAINT "chk_checklist_satisfied_requires_doc"
    CHECK ("status" <> 'SATISFIED' OR "satisfied_document_id" IS NOT NULL),
  ADD CONSTRAINT "chk_checklist_waived_requires_approval"
    CHECK (
      "status" <> 'WAIVED'
      OR (
        "allow_waiver" = true
        AND "waiver_status" = 'APPROVED'
        AND "waiver_reason" IS NOT NULL
        AND LENGTH(TRIM("waiver_reason")) > 0
        AND "waiver_requested_by_id" IS NOT NULL
        AND "waiver_approved_by_id" IS NOT NULL
        AND "waiver_approved_at" IS NOT NULL
        AND "waiver_requested_by_id" <> "waiver_approved_by_id"
      )
    );

-- JobDocumentWaiverLog: non-empty reason
ALTER TABLE "job_document_waiver_logs"
  ADD CONSTRAINT "chk_waiver_logs_reason"
    CHECK (LENGTH(TRIM("reason")) > 0);

-- MilestoneType: positive default sequence
ALTER TABLE "milestone_types"
  ADD CONSTRAINT "chk_milestone_types_default_seq"
    CHECK ("default_sequence" >= 1);

-- JobMilestone: sequence & occurrence integrity + active partial unique indexes
ALTER TABLE "job_milestones"
  ADD CONSTRAINT "chk_job_milestones_seq"
    CHECK ("sequence_no" >= 1),
  ADD CONSTRAINT "chk_job_milestones_occurrence"
    CHECK ("occurrence_no" >= 1),
  ADD CONSTRAINT "chk_job_milestones_completed_actual_at"
    CHECK ("status" <> 'COMPLETED' OR "actual_at" IS NOT NULL);

CREATE UNIQUE INDEX "uq_job_milestones_active_seq"
  ON "job_milestones"("job_id", "sequence_no")
  WHERE "status" <> 'CANCELLED';

CREATE UNIQUE INDEX "uq_job_milestones_active_occurrence"
  ON "job_milestones"("job_id", "milestone_type_id", "occurrence_no")
  WHERE "status" <> 'CANCELLED';

-- JobMilestoneHistory: reason required on CORRECTED or CANCELLED
ALTER TABLE "job_milestone_history"
  ADD CONSTRAINT "chk_milestone_history_reason"
    CHECK (
      "change_type" NOT IN ('CORRECTED', 'CANCELLED')
      OR ("reason" IS NOT NULL AND LENGTH(TRIM("reason")) > 0)
    );

-- ProofOfDelivery: maker-checker, rejection/verification integrity, and one active POD per Job
ALTER TABLE "proof_of_deliveries"
  ADD CONSTRAINT "chk_pod_rejected_reason"
    CHECK ("status" <> 'REJECTED' OR ("rejection_reason" IS NOT NULL AND LENGTH(TRIM("rejection_reason")) > 0)),
  ADD CONSTRAINT "chk_pod_verified_requires_verifier"
    CHECK ("status" <> 'VERIFIED' OR ("verified_by_id" IS NOT NULL AND "verified_at" IS NOT NULL)),
  ADD CONSTRAINT "chk_pod_maker_checker"
    CHECK ("verified_by_id" IS NULL OR "verified_by_id" <> "uploaded_by_id");

CREATE UNIQUE INDEX "uq_pod_active_per_job"
  ON "proof_of_deliveries"("job_id")
  WHERE "status" IN ('PENDING_VERIFICATION', 'VERIFIED');

-- CustomerNotification & NotificationDeliveryAttempt
ALTER TABLE "customer_notifications"
  ADD CONSTRAINT "chk_customer_notifications_retries"
    CHECK ("retry_count" >= 0 AND "max_retries" >= 1);

ALTER TABLE "notification_delivery_attempts"
  ADD CONSTRAINT "chk_notification_attempts_no"
    CHECK ("attempt_no" >= 1);
