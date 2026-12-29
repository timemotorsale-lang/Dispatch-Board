ALTER TABLE "MoneyEntry" ADD COLUMN "partPurchaseOrderId" TEXT;
ALTER TABLE "MoneyEntry" ADD CONSTRAINT "MoneyEntry_partPurchaseOrderId_fkey" FOREIGN KEY ("partPurchaseOrderId") REFERENCES "PartPurchaseOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "MoneyEntry_partPurchaseOrderId_idx" ON "MoneyEntry"("partPurchaseOrderId");
-- Corrections retain the original source; only one current expense can represent a purchase.
CREATE UNIQUE INDEX "MoneyEntry_one_current_parts_expense" ON "MoneyEntry"("partPurchaseOrderId") WHERE "partPurchaseOrderId" IS NOT NULL AND kind = 'EXPENSE' AND "approvalStatus" <> 'SUPERSEDED';
CREATE FUNCTION money_parts_source_integrity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."partPurchaseOrderId" IS DISTINCT FROM OLD."partPurchaseOrderId" THEN
    RAISE EXCEPTION 'Original parts purchase link cannot be overwritten.';
  END IF;
  IF NEW."partPurchaseOrderId" IS NOT NULL AND (NEW.kind <> 'EXPENSE' OR NOT EXISTS (
    SELECT 1 FROM "PartPurchaseOrder" po JOIN "PartRequisition" req ON req.id=po."requisitionId" JOIN "RepairPartDemand" dem ON dem.id=req."demandId"
    WHERE po.id=NEW."partPurchaseOrderId" AND po."organizationId"=NEW."organizationId" AND dem."repairOrderId"=NEW."repairOrderId"
  )) THEN RAISE EXCEPTION 'Parts purchase expense scope mismatch.'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "MoneyEntry_parts_source_integrity" BEFORE INSERT OR UPDATE ON "MoneyEntry" FOR EACH ROW EXECUTE FUNCTION money_parts_source_integrity();
