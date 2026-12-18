CREATE OR REPLACE FUNCTION guard_vehicle_use_commercial_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  draft_claims jsonb;
  documented_reconciliation boolean;
BEGIN
  IF NEW."status" NOT IN ('RESERVED', 'CHECKED_OUT') THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW."organizationId" || ':' || NEW."vehicleId", 0));
  IF EXISTS (SELECT 1 FROM "VehicleUseBooking" b WHERE b."organizationId" = NEW."organizationId" AND b."vehicleId" = NEW."vehicleId" AND b."id" <> NEW."id" AND b."status" IN ('RETURNED', 'RETURNED_REVIEW') AND vehicle_return_review_pending(b)) THEN
    RAISE EXCEPTION 'Complete the prior vehicle return review before assigning this vehicle.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "Vehicle" v WHERE v."id" = NEW."vehicleId" AND v."organizationId" = NEW."organizationId" AND v."status" = 'SOLD')
    OR EXISTS (SELECT 1 FROM "InventoryUnit" i WHERE i."organizationId" = NEW."organizationId" AND i."vehicleId" = NEW."vehicleId" AND i."closedAt" IS NULL AND i."lifecycleStage" IN ('RESERVED_DEAL_PENDING', 'SOLD', 'DELIVERED', 'WHOLESALED_OR_OTHER_DISPOSITION'))
    OR EXISTS (SELECT 1 FROM "VehicleCommercialHandoff" h WHERE h."organizationId" = NEW."organizationId" AND h."vehicleId" = NEW."vehicleId" AND h."handoffType" = 'DELIVERY' AND h."status" = 'COMPLETED')
    OR EXISTS (
      SELECT 1 FROM "SalesDocumentJacket" j JOIN "Vehicle" v ON v."id" = NEW."vehicleId"
      WHERE (j."organizationId" = NEW."organizationId" OR (NEW."organizationId" = 'org-time-motor-sales' AND j."organizationId" = 'default-org'))
        AND vehicle_commercial_pathway(j."pathway") AND j."state" IN ('CLOSED', 'DELIVERED_FUNDING_PENDING', 'UNWIND_PENDING')
        AND ((v."vin" ~ '^[A-HJ-NPR-Z0-9]{17}$' AND v."vin" = upper(btrim(j."vin"))) OR vehicle_commercial_reference_matches(v, j."stockNumber") OR vehicle_commercial_reference_matches(v, j."vehicleReference"))
    ) THEN
    RAISE EXCEPTION 'This vehicle has a sale or retail reservation. Resolve it in the sales workflow before assigning temporary use.' USING ERRCODE = 'check_violation';
  END IF;
  -- A draft marked Sold is not evidence of physical delivery. Only the manager's
  -- documented test-drive reconciliation may record actual custody despite these
  -- draft claims. Actual sale/delivery, retail reservation, and return holds above
  -- remain hard blockers, as do ordinary reservations and new releases.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('dealNumber', d."dealNumber", 'pathway', d."pathway", 'status', d."status") ORDER BY d."dealNumber"), '[]'::jsonb) INTO draft_claims
      FROM "DealDeskDraft" d
      LEFT JOIN "DealWorkflowContext" c ON c."draftId" = d."id"
      JOIN "Vehicle" v ON v."id" = NEW."vehicleId"
      WHERE (d."organizationId" = NEW."organizationId" OR (NEW."organizationId" = 'org-time-motor-sales' AND d."organizationId" = 'default-org'))
        AND vehicle_commercial_pathway(d."pathway")
        AND (d."status" = 'SOLD' OR (d."status" = 'PENDING' AND d."snapshot" ? 'desk:soldVehicleId'))
        AND (COALESCE(d."snapshot" ->> 'desk:soldVehicleId', c."vehicleId", d."snapshot" #>> '{desk:identity,vehicleId}') = v."id"
          OR (v."vin" ~ '^[A-HJ-NPR-Z0-9]{17}$' AND v."vin" = upper(COALESCE(NULLIF(btrim(d."snapshot" -> (d."pathway" || ':vehicleFacts') ->> 'vin'), ''), btrim(d."vehicleReference"))))
          OR vehicle_commercial_reference_matches(v, d."snapshot" -> (d."pathway" || ':vehicleFacts') ->> 'stockNumber')
          OR vehicle_commercial_reference_matches(v, d."vehicleReference"));
  IF jsonb_array_length(draft_claims) > 0 THEN
    documented_reconciliation := NEW."status" = 'CHECKED_OUT'
      AND NEW."checkedOutAt" IS NOT NULL AND NEW."checkedOutAt" <= (clock_timestamp() AT TIME ZONE 'UTC') + interval '1 minute'
      AND NEW."returnedAt" IS NULL AND NEW."expectedReturnAt" > NEW."checkedOutAt"
      AND COALESCE(NEW."departureSnapshot" @> '{"guided":true,"historicalHandoff":true,"commercialClaimReconciliation":true,"physicalHandover":true,"keysVerified":true}'::jsonb, false)
      AND NULLIF(btrim(NEW."departureSnapshot" ->> 'reconciledBy'), '') IS NOT NULL
      AND NULLIF(btrim(NEW."departureSnapshot" ->> 'reason'), '') IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM "DealWorkflowContext" c
        JOIN "DealDeskDraft" d ON d.id = c."draftId"
        JOIN "Vehicle" v ON v.id = c."vehicleId" AND v."organizationId" = c."organizationId"
        JOIN "SalesDocumentJacket" j ON j.id = NEW."agreementJacketId"
        WHERE c.id = NEW."contextId" AND c."organizationId" = NEW."organizationId" AND c."vehicleId" = NEW."vehicleId"
          AND d.pathway = 'test-drive' AND d.status NOT IN ('ARCHIVED','CANCELLED','LOST') AND v.status = 'ACTIVE'
          AND d.snapshot #>> '{jackets,test-drive}' = j.id
          AND j."organizationId" = d."organizationId" AND j.pathway = 'test-drive' AND j.state = 'CHECKED_OUT'
          AND j."customerId" = c."customerId" AND upper(btrim(j.vin)) = upper(btrim(v.vin))
          AND EXISTS (SELECT 1 FROM "SalesDocumentPacketVersion" p WHERE p."jacketId" = j.id AND p.phase = 'CHECKOUT' AND p.disposition = 'CHECKED_OUT')
      );
    IF NOT COALESCE(documented_reconciliation, false) THEN
      RAISE EXCEPTION 'This vehicle has a sale or retail reservation. Resolve it in the sales workflow before assigning temporary use.' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'INSERT' OR OLD."status" = 'RESERVED' THEN
      NEW."departureSnapshot" := jsonb_set(NEW."departureSnapshot", '{commercialClaimsAtReconciliation}', draft_claims, true);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

