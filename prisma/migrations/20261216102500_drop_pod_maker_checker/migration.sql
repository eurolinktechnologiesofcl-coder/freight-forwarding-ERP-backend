-- Drop maker-checker constraint so POD uploaders can verify their own POD
ALTER TABLE "proof_of_deliveries" DROP CONSTRAINT IF EXISTS "chk_pod_maker_checker";
