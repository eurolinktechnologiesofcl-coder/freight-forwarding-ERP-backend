-- Phase 2B follow-up constraints (executed in a separate transaction after
-- NotificationDeliveryStatus.SKIPPED_NO_RECIPIENT has been committed).

ALTER TABLE "customer_notifications"
ADD CONSTRAINT "chk_customer_notifications_recipient_or_skip"
CHECK (
    (
        "delivery_status" = 'SKIPPED_NO_RECIPIENT'
        AND "recipient_email" IS NULL
        AND "skip_reason" IS NOT NULL
        AND LENGTH(TRIM("skip_reason")) > 0
    )
    OR
    (
        "delivery_status" <> 'SKIPPED_NO_RECIPIENT'
        AND "recipient_email" IS NOT NULL
        AND LENGTH(TRIM("recipient_email")) > 0
        AND "skip_reason" IS NULL
    )
);
