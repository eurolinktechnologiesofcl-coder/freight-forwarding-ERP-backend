-- Add Master Data Port references to leads
ALTER TABLE "leads" ADD COLUMN "origin_port_id" UUID;
ALTER TABLE "leads" ADD COLUMN "destination_port_id" UUID;

CREATE INDEX "leads_origin_port_id_idx" ON "leads"("origin_port_id");
CREATE INDEX "leads_destination_port_id_idx" ON "leads"("destination_port_id");

ALTER TABLE "leads" ADD CONSTRAINT "leads_origin_port_id_fkey" FOREIGN KEY ("origin_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_destination_port_id_fkey" FOREIGN KEY ("destination_port_id") REFERENCES "ports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
