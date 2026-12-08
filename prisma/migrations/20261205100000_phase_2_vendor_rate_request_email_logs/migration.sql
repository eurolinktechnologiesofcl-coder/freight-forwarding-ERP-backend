-- CreateTable
CREATE TABLE "vendor_rate_request_email_logs" (
    "id" UUID NOT NULL,
    "rate_request_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "vendor_id" UUID,
    "agent_id" UUID,
    "notification_template_id" UUID,
    "recipient_email" VARCHAR(255) NOT NULL,
    "delivery_status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "error_message" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_rate_request_email_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_rate_request_email_logs_rate_request_id_delivery_sta_idx" ON "vendor_rate_request_email_logs"("rate_request_id", "delivery_status");

-- CreateIndex
CREATE INDEX "vendor_rate_request_email_logs_recipient_id_delivery_status_idx" ON "vendor_rate_request_email_logs"("recipient_id", "delivery_status");

-- CreateIndex
CREATE INDEX "vendor_rate_request_email_logs_vendor_id_idx" ON "vendor_rate_request_email_logs"("vendor_id");

-- CreateIndex
CREATE INDEX "vendor_rate_request_email_logs_agent_id_idx" ON "vendor_rate_request_email_logs"("agent_id");

-- AddForeignKey
ALTER TABLE "vendor_rate_request_email_logs" ADD CONSTRAINT "vendor_rate_request_email_logs_rate_request_id_fkey" FOREIGN KEY ("rate_request_id") REFERENCES "vendor_rate_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_email_logs" ADD CONSTRAINT "vendor_rate_request_email_logs_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "vendor_rate_request_recipients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_email_logs" ADD CONSTRAINT "vendor_rate_request_email_logs_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_email_logs" ADD CONSTRAINT "vendor_rate_request_email_logs_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_rate_request_email_logs" ADD CONSTRAINT "vendor_rate_request_email_logs_notification_template_id_fkey" FOREIGN KEY ("notification_template_id") REFERENCES "notification_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
