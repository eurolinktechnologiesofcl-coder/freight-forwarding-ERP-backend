-- CreateTable
CREATE TABLE "document_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_types_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_types_code_key" ON "document_types"("code");

-- CreateIndex
CREATE INDEX "document_types_is_active_idx" ON "document_types"("is_active");

-- Seed default document types
INSERT INTO "document_types" ("code", "name") VALUES
    ('BILL_OF_LADING', 'Bill of Lading'),
    ('AIR_WAYBILL', 'Air Waybill'),
    ('COMMERCIAL_INVOICE', 'Commercial Invoice'),
    ('PACKING_LIST', 'Packing List'),
    ('CERTIFICATE_OF_ORIGIN', 'Certificate of Origin'),
    ('CUSTOMS_DECLARATION', 'Customs Declaration'),
    ('DELIVERY_ORDER', 'Delivery Order'),
    ('INSURANCE_CERTIFICATE', 'Insurance Certificate')
ON CONFLICT ("code") DO NOTHING;
