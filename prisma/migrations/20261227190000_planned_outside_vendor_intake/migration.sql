ALTER TABLE "ServiceVisit" ALTER COLUMN "arrivedAt" DROP NOT NULL;
ALTER TABLE "RepairVendorWork" ALTER COLUMN "sentAt" DROP NOT NULL;
ALTER TABLE "RepairVendorWork" ADD COLUMN "plannedOutsideVendor" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "RepairVendorWork" ADD COLUMN "plannedPartsList" TEXT, ADD COLUMN "plannedPartsRequired" BOOLEAN;
