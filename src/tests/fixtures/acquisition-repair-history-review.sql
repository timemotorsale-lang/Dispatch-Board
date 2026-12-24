BEGIN;
DO $$ BEGIN
  IF current_database() <> 'dispatch_collections_nhtsa_fixture'
     OR NOT EXISTS (
       SELECT 1 FROM "InventoryUnit" u JOIN "RepairOrder" r ON r.id='syn-nhtsa-ro'
       WHERE u.id='syn-profit-unit-1' AND u."organizationId"=r."organizationId"
         AND u."vehicleId"='synthetic-clarity-verified' AND u."closedAt">=u."financialAcquiredAt"+interval '6 days'
     ) THEN RAISE EXCEPTION 'Exact isolated acquisition profitability unit fixture required.'; END IF;
END $$;
-- Two distinct completed electrical work orders in one synthetic acquisition cycle.
-- The actual reviews are subsequently recorded through saveActualCostReview in the isolated integration test.
CREATE TEMP TABLE profit_recon_cycle ON COMMIT DROP AS
SELECT u.id AS "unitId",u."organizationId",u."locationId",u."vehicleId",u."ownerUserId",
       'syn-profit-recon-'||x.suffix AS prefix,
       u."financialAcquiredAt"+x.open_days*interval '1 day' AS opened,
       u."financialAcquiredAt"+x.close_days*interval '1 day' AS closed,
       '{"version":"stored-estimate-allocation-v1","lines":[{"key":"electrical","type":"LABOR","quantity":1,"unitPriceCents":20000,"totalCents":20000,"laborGuideMinutes":60,"taxable":false}],"subtotalCents":20000,"discountCents":0,"taxCents":0,"totalCents":20000,"laborSubtotalCents":20000,"partsSubtotalCents":0,"feeSubtotalCents":0,"proposedMinutes":60}'::jsonb AS ledger
FROM "InventoryUnit" u CROSS JOIN (VALUES ('a',1,2),('b',3,4)) AS x(suffix,open_days,close_days)
WHERE u.id='syn-profit-unit-1';
INSERT INTO "ServiceVisit"(id,"organizationId","locationId","vehicleId","inventoryUnitId",origin,"intakeSource","arrivedAt","concernSummary","consentStatus","transportMode","createdByUserId","updatedAt")
SELECT prefix||'-visit',"organizationId","locationId","vehicleId","unitId",'INVENTORY_RECON','INVENTORY_RECON',opened,'Synthetic electrical recon work','NOT_REQUIRED','INTERNAL_TRANSPORT',"ownerUserId",now() FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairOrder"(id,"organizationId","locationId","serviceVisitId","repairOrderNumber","vehicleId","inventoryUnitId",origin,"intakeSource",stage,"operatingState","openedAt","stageStartedAt","ownerUserId","targetAt","nextAction","closedAt","updatedAt")
SELECT prefix,"organizationId","locationId",prefix||'-visit',upper(prefix),"vehicleId","unitId",'INVENTORY_RECON','INVENTORY_RECON','CLOSED','CLOSED',opened,closed,"ownerUserId",closed,'Closed',closed,now() FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairEstimateVersion"(id,"organizationId","repairOrderId",version,status,"lineItems","laborSubtotalCents","partsSubtotalCents","feeSubtotalCents","taxCents","discountCents","totalCents","taxBoundary","expiresAt","presentedAt","presentationChannel","authorUserId")
SELECT prefix||'-est',"organizationId",prefix,1,'PRESENTED',ledger->'lines',20000,0,0,0,0,20000,'SYNTHETIC',closed,opened,'IN_PERSON',"ownerUserId" FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairAuthorization"(id,"organizationId","repairOrderId","estimateVersionId",disposition,channel,"authorizedLineKeys","authorizedAmountCents","decisionActorType","decisionActorName","decidedByUserId",reason,"decidedAt")
SELECT prefix||'-auth',"organizationId",prefix,prefix||'-est','ACCEPTED','IN_PERSON','["electrical"]',20000,'MANAGER','Synthetic manager',"ownerUserId",'Synthetic recon authorization',opened FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairJob"(id,"organizationId","repairOrderId","jobNumber","estimateVersionId","authorizationId","authorizedLineKey","workTypeCode",description,"plannedCorrection","laborGuideMinutes","requiredSkills","requiredCertifications","bayRequirements","toolRequirements",priority,"dependencyJobIds",status,"readinessReasonCodes","authorizedAmountCents","createdByUserId","updatedAt")
SELECT prefix||'-job',"organizationId",prefix,'SYN-RECON-JOB',prefix||'-est',prefix||'-auth','electrical','ELECTRICAL','Synthetic electrical work','Synthetic correction',60,'[]','[]','[]','[]','NORMAL','[]','QC_PASSED','[]',20000,"ownerUserId",now() FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairJobLaborClock"(id,"organizationId","repairJobId","technicianUserId",state,"startedAt","accumulatedMinutes","finishedAt","updatedAt")
SELECT prefix||'-clock',"organizationId",prefix||'-job',"ownerUserId",'FINISHED',closed-interval '3 hours',60,closed-interval '2 hours',now() FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairQualityInspection"(id,"organizationId","repairOrderId","repairJobId",version,disposition,"templateCode","templateVersion","templateSnapshot","checkResults","completionEvidence","safetyChecksPassed","peerVerificationRequired","peerVerificationPassed","roadTestRequired","roadTestOutcome","roadTestEvidence","failureReasonCodes","inspectorUserId","inspectedAt")
SELECT prefix||'-qc',"organizationId",prefix,prefix||'-job',1,'PASSED','SYN',1,'{}','[]','[]',true,false,false,false,'NOT_REQUIRED','[]','[]',"ownerUserId",closed-interval '1 hour' FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairOrderReleaseAuthorization"(id,"organizationId","repairOrderId",destination,"qcInspectionIds","releaseEvidence","keysVerified","openExceptions","authorizedByUserId","authorizedAt",reason)
SELECT prefix||'-release',"organizationId",prefix,'INVENTORY_TITLE_OR_MERCHANDISING',jsonb_build_array(prefix||'-qc'),'["synthetic"]',true,'[]',"ownerUserId",closed-interval '30 minutes','Synthetic fixture' FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "ServiceInvoicePackage"(id,"organizationId","repairOrderId",version,status,"lineItems","authorizedTotalCents","installedPartsCostCents","clockedLaborMinutes","sourceSnapshot","mismatchCodes","createdByUserId",reason,"generatedAt")
SELECT prefix||'-package',"organizationId",prefix,1,'ACCEPTED',ledger->'lines',20000,0,60,jsonb_build_object('commercial',ledger,'fingerprint',prefix||'-fingerprint','estimateId',prefix||'-est','authorizationId',prefix||'-auth','billingMode','INTERNAL_COST'),'[]',"ownerUserId",'Synthetic fixture',closed-interval '15 minutes' FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairOrderClosureEvent"(id,"organizationId","repairOrderId",version,type,"invoicePackageId","keysVerified","handoffEvidence","priorStage","resultingStage","actorUserId",reason,"correlationId","occurredAt")
SELECT prefix||'-close',"organizationId",prefix,1,'CLOSED',prefix||'-package',true,'["synthetic inventory handoff"]','HANDOFF','CLOSED',"ownerUserId",'Synthetic fixture',prefix||'-correlation',closed FROM profit_recon_cycle ON CONFLICT(id) DO NOTHING;
INSERT INTO "RepairComebackCase"(id,"organizationId","originalRepairOrderId","originalRepairJobId","caseNumber",status,"reportedConcern","reasonCategory",responsibility,"followUpDueAt","createdByUserId","reportedAt","resolvedAt","updatedAt")
SELECT prefix||'-cb',"organizationId",prefix,prefix||'-job','SYN-PROFIT-RECON-CB','CLOSED','Synthetic return concern','WORKMANSHIP_REVIEW','DEALERSHIP',closed+interval '2 days',"ownerUserId",closed+interval '1 day',closed+interval '2 days',now() FROM profit_recon_cycle WHERE prefix='syn-profit-recon-a' ON CONFLICT(id) DO NOTHING;
DO $$ BEGIN
 IF (SELECT count(*) FROM "RepairOrder" WHERE id IN ('syn-profit-recon-a','syn-profit-recon-b') AND "inventoryUnitId"='syn-profit-unit-1' AND origin='INVENTORY_RECON' AND stage='CLOSED') <> 2
    THEN RAISE EXCEPTION 'Synthetic linked recon orders missing.'; END IF;
END $$;
COMMIT;
