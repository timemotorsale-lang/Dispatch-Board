-- Preserve all original intake evidence. Permit only the first planned vendor
-- receipt to establish the previously unknown arrival, backed by its immutable event.
CREATE OR REPLACE FUNCTION prevent_repair_order_intake_mutation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."arrivedAt" IS NULL AND NEW."arrivedAt" IS NOT NULL
     AND (to_jsonb(OLD) - 'arrivedAt') = (to_jsonb(NEW) - 'arrivedAt')
     AND EXISTS (
       SELECT 1 FROM "RepairOrder" r
       JOIN "RepairVendorWork" w ON w."repairOrderId" = r.id AND w."organizationId" = r."organizationId"
       JOIN "RepairVendorWorkEvent" e ON e."vendorWorkId" = w.id AND e."organizationId" = w."organizationId"
       WHERE r."serviceVisitId" = OLD.id AND r."organizationId" = OLD."organizationId"
         AND w."plannedOutsideVendor" AND w."sentAt" = NEW."arrivedAt"
         AND e."version" = w."version" AND e."fromStatus" = 'SCHEDULED' AND e."toStatus" = 'ESTIMATE_NEEDED'
         AND e."occurredAt" = NEW."arrivedAt" AND jsonb_typeof(e."evidence") = 'array'
         AND jsonb_array_length(e."evidence") > 0
     ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ServiceVisit intake evidence is immutable';
END;
$$ LANGUAGE plpgsql;
