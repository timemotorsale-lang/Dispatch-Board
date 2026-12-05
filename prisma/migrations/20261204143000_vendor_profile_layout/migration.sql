ALTER TABLE "Vendor" ADD COLUMN "billingExpandedByDefault" BOOLEAN;

ALTER TABLE "VendorNote"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'COMMENT',
  ADD CONSTRAINT "VendorNote_kind_check" CHECK ("kind" IN ('COMMENT', 'EMAIL', 'PHONE', 'MEETING', 'OTHER'));
