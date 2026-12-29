-- Permit only a one-time reversal marker with matching compensating stock evidence.
-- Every original receipt field and deletion remains immutable.
CREATE FUNCTION guard_part_receipt_reversal_marker() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."reversedAt" IS NULL AND OLD."reversalCorrelationId" IS NULL
      AND NEW."reversedAt" IS NOT NULL AND NEW."reversalCorrelationId" IS NOT NULL
      AND (to_jsonb(OLD) - 'reversedAt' - 'reversalCorrelationId') = (to_jsonb(NEW) - 'reversedAt' - 'reversalCorrelationId')
      AND jsonb_array_length(OLD.lines) > 0
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(OLD.lines) WITH ORDINALITY AS line(value, ordinal)
        WHERE NOT EXISTS (
          SELECT 1 FROM "PartStockLedgerEntry" original
          JOIN "PartStockLedgerEntry" reversal ON reversal."reversalOfEntryId" = original.id
          WHERE original."organizationId" = OLD."organizationId"
            AND original."sourceType" = 'PART_RECEIPT_LINE'
            AND original."sourceId" = OLD.id || ':' || (line.ordinal - 1)::text
            AND original."stockLocationId" = OLD."stockLocationId"
            AND original."partId" = line.value->>'partId'
            AND original."movementType" = 'RECEIPT'
            AND reversal."organizationId" = original."organizationId"
            AND reversal."stockLocationId" = original."stockLocationId"
            AND reversal."partId" = original."partId"
            AND reversal."movementType" = 'REVERSAL'
            AND reversal."sourceType" = 'PART_RECEIPT_REVERSAL'
            AND reversal."sourceId" = original."sourceId"
            AND reversal."quantityDelta" = -original."quantityDelta"
            AND reversal."allocatedDelta" = -original."allocatedDelta"
            AND reversal."unitCostCents" = original."unitCostCents"
            AND reversal."correlationId" = NEW."reversalCorrelationId"
        )
      ) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'PartReceipt is immutable except for a linked reversal marker';
END;
$$;
DROP TRIGGER "PartReceipt_prevent_mutation" ON "PartReceipt";
CREATE TRIGGER "PartReceipt_prevent_mutation" BEFORE UPDATE OR DELETE ON "PartReceipt" FOR EACH ROW EXECUTE FUNCTION guard_part_receipt_reversal_marker();
