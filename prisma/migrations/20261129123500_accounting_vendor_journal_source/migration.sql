ALTER TABLE "AccountingShadowJournal" ADD COLUMN "vendorId" TEXT, ADD COLUMN "vendorDocumentId" TEXT, ADD COLUMN "vendorDocumentVersion" INTEGER;
ALTER TABLE "AccountingShadowJournal" ADD CONSTRAINT "AccountingShadowJournal_vendor_document_fkey"
  FOREIGN KEY ("organizationId","vendorId","vendorDocumentId") REFERENCES "VendorBillingDocument"("organizationId","vendorId","id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountingShadowJournal" ADD CONSTRAINT "AccountingShadowJournal_vendor_source_check" CHECK (
  ("vendorId" IS NULL AND "vendorDocumentId" IS NULL AND "vendorDocumentVersion" IS NULL)
  OR ("vendorId" IS NOT NULL AND "vendorDocumentId" IS NOT NULL AND "vendorDocumentVersion" > 0 AND "vendorDocumentVersion" IS NOT NULL AND "reversalOfId" IS NULL)
);
CREATE UNIQUE INDEX "AccountingShadowJournal_active_vendor_source_key" ON "AccountingShadowJournal"("organizationId","vendorDocumentId")
  WHERE "vendorDocumentId" IS NOT NULL AND "status" <> 'DISCARDED';

CREATE FUNCTION accounting_shadow_guard_vendor_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invoice "VendorBillingDocument"%ROWTYPE;
BEGIN
  IF NEW."vendorDocumentId" IS NULL OR NEW."status" = 'DISCARDED' THEN RETURN NEW; END IF;
  SELECT * INTO invoice FROM "VendorBillingDocument" WHERE "organizationId"=NEW."organizationId"
    AND "vendorId"=NEW."vendorId" AND "id"=NEW."vendorDocumentId" FOR SHARE;
  IF NOT FOUND OR invoice."status" <> 'POSTED' OR invoice."kind" <> 'INVOICE' OR invoice."taxCents" <> 0
      OR invoice."version" <> NEW."vendorDocumentVersion" OR invoice."issueDate" <> NEW."postingDate" THEN
    RAISE EXCEPTION 'Vendor invoice changed or is not eligible for a shadow journal';
  END IF;
  IF NEW."status" = 'POSTED' THEN
    IF (SELECT count(*) FROM "AccountingShadowLine" WHERE "organizationId"=NEW."organizationId" AND "journalId"=NEW."id") <> 2
      OR EXISTS (
        SELECT 1 FROM "AccountingShadowLine" WHERE "organizationId"=NEW."organizationId" AND "journalId"=NEW."id"
        AND ("cents" <> invoice."amountCents" OR NOT (
          (invoice."direction"='PAYABLE' AND (("side"='DEBIT' AND "code" IN ('1200','1300','5000','5100','5900')) OR ("side"='CREDIT' AND "code"='2000')))
          OR (invoice."direction"='RECEIVABLE' AND (("side"='DEBIT' AND "code"='1100') OR ("side"='CREDIT' AND "code" IN ('4100','4200','4300','4400'))))
        ))
      ) THEN
      RAISE EXCEPTION 'Vendor journal amounts and accounts must match the invoice';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_guard_vendor_document BEFORE INSERT OR UPDATE ON "AccountingShadowJournal"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_guard_vendor_document();
