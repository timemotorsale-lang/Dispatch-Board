-- Synthetic-only browser fixture. Never execute against production.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'dispatch_collections_nhtsa_fixture' OR NOT EXISTS (
    SELECT 1 FROM "RepairOrder" WHERE id='syn-nhtsa-ro' AND "vehicleId"='synthetic-clarity-verified' AND "locationId"='syn-nhtsa-location'
  ) OR NOT EXISTS (
    SELECT 1 FROM "Vehicle" WHERE id='synthetic-clarity-generic' AND "vehicleNumber"='SYN-NHTSA-1'
  ) THEN RAISE EXCEPTION 'Synthetic NHTSA fixture required'; END IF;
END $$;
INSERT INTO "InventoryAcquisitionCase" (id,"organizationId","locationId","vehicleId","ownerUserId",source,"sourceReference","acquisitionType","intendedUse",status,"identitySnapshot","evidenceSnapshot","appraisalSnapshot","recommendationSnapshot","authorizationSnapshot","offerSnapshot","commitmentSnapshot","resolutionSnapshot","expiresAt","updatedAt")
SELECT 'syn-portfolio-case',"organizationId","locationId",'synthetic-clarity-generic',"ownerUserId",'SYNTHETIC','SYN-PORTFOLIO','PURCHASE','RETAIL','EVIDENCE_REQUIRED','{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,'{}'::jsonb,now()+interval '7 days',now()
FROM "RepairOrder" WHERE id='syn-nhtsa-ro' ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryUnit" (id,"organizationId","locationId","vehicleId","ownerUserId","inventoryNumber","financialAcquiredAt","stageStartedAt","targetAt","nextAction","updatedAt")
SELECT 'syn-portfolio-unit',"organizationId","locationId","vehicleId","ownerUserId",'SYN-PORTFOLIO-UNIT',now(),now(),now()+interval '7 days','Synthetic review',now()
FROM "RepairOrder" WHERE id='syn-nhtsa-ro' ON CONFLICT(id) DO NOTHING;
COMMIT;
