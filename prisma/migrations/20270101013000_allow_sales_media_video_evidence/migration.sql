-- Align the evidence table with the governed sales-media upload types.
-- Non-video evidence retains the original 10 MiB size restriction.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE "VehicleEvidenceObject"
  DROP CONSTRAINT "VehicleEvidenceObject_content_type_check",
  DROP CONSTRAINT "VehicleEvidenceObject_byte_size_check",
  ADD CONSTRAINT "VehicleEvidenceObject_content_type_check"
    CHECK ("contentType" IN ('application/pdf','image/jpeg','image/png','image/webp','text/plain','video/mp4','video/webm')),
  ADD CONSTRAINT "VehicleEvidenceObject_byte_size_check"
    CHECK ("byteSize" BETWEEN 1 AND
      CASE WHEN "contentType" IN ('video/mp4','video/webm') THEN 25165824 ELSE 10485760 END);
COMMIT;
