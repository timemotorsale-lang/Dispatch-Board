-- Synthetic-only approved retail price, documented incurred cost, and verified frontline timeline.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
DO $$ BEGIN
  IF current_database() <> 'dispatch_collections_nhtsa_fixture' OR NOT EXISTS (
    SELECT 1 FROM "RepairOrder" WHERE id='syn-nhtsa-ro' AND "vehicleId"='synthetic-clarity-verified' AND "locationId"='syn-nhtsa-location'
  ) THEN RAISE EXCEPTION 'Synthetic NHTSA fixture required'; END IF;
END $$;
CREATE TEMP TABLE synthetic_profit_cycle ON COMMIT DROP AS
SELECT "organizationId","locationId","vehicleId","ownerUserId",
 date_trunc('day',now())-interval '40 days' AS acquired,
 date_trunc('day',now())-interval '35 days' AS authorized,
 date_trunc('day',now())-interval '34 days' AS frontline,
 date_trunc('day',now())-interval '16 days' AS sold,
 date_trunc('day',now())-interval '15 days' AS delivered,
 date_trunc('day',now())-interval '14 days' AS closed
FROM "RepairOrder" WHERE id='syn-nhtsa-ro';
CREATE TEMP TABLE synthetic_profit_snapshots ON COMMIT DROP AS
SELECT *,
 jsonb_build_object('authorizedAt',to_char(authorized,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'inventoryUnitVersion',3,'packageVersion',1,'reviewerUserId',"ownerUserId") AS release,
 jsonb_build_object('observedAt',to_char(frontline,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'physicalAvailable',true,'internalAvailable',true,'digitalAvailable',true) AS ready,
 jsonb_build_object('approved',true,'exactPriceCents',1000000,'dealReference','SYN-PROFIT-DEAL-1','approvedAt',to_char(sold,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'approverUserId',"ownerUserId") AS sale,
 jsonb_build_object('occurredAt',to_char(delivered,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'evidenceObjectIds',jsonb_build_array('synthetic-delivery-evidence')) AS delivery,
 jsonb_build_object('acknowledged',true,'deliveryOccurredAt',to_char(delivered,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expectedDealReference','SYN-PROFIT-DEAL-1','returnedDealReference','SYN-PROFIT-DEAL-1','externalReference','SYN-ACK-1','externalSystemCode','SYNTHETIC','reconciledAt',to_char(closed,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'status','MATCHED') AS reconciliation
FROM synthetic_profit_cycle;
INSERT INTO "InventoryUnit"(id,"organizationId","vehicleId","inventoryNumber","lifecycleStage","operatingState","financialAcquiredAt","stageStartedAt","ownerUserId","locationId","targetAt","nextAction","stateReason",version,"closedAt","createdAt","updatedAt")
SELECT 'syn-profit-unit-1',"organizationId","vehicleId",'SYN-PROFIT-UNIT-1','DELIVERED','CLOSED',acquired,closed,"ownerUserId","locationId",closed,'Reconciled synthetic delivery','Synthetic closed inventory',6,closed,acquired,closed
FROM synthetic_profit_snapshots ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryUnitCost"(id,"organizationId","inventoryUnitId",category,"amountCents",currency,status,source,confidence,"observedAt","incurredAt",reference,"createdByUserId","createdAt")
SELECT 'syn-profit-acquisition-1',"organizationId",'syn-profit-unit-1','ACQUISITION',800000,'USD','INCURRED','MANUAL_STAFF_REPORT','MEDIUM',acquired,acquired,'SYN-PROFIT-PURCHASE-1',"ownerUserId",acquired FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryUnitCost"(id,"organizationId","inventoryUnitId",category,"amountCents",currency,status,source,confidence,"observedAt","incurredAt",reference,"createdByUserId","createdAt")
SELECT 'syn-profit-recon-1',"organizationId",'syn-profit-unit-1','RECONDITIONING',40000,'USD','INCURRED','MANUAL_STAFF_REPORT','MEDIUM',authorized,authorized,'SYN-PROFIT-RECON-1',"ownerUserId",authorized FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryFrontlineWorkflow"(id,"organizationId","locationId","inventoryUnitId","ownerUserId","workflowVersion","policyVersion",stage,"operatingState","acquisitionSnapshot","transportSnapshot","receiptSnapshot","inspectionSnapshot","reconSnapshot","executionSnapshot","qualitySnapshot","titleSnapshot","merchandisingSnapshot","releaseSnapshot","postReleaseSnapshot","exceptionSnapshot","targetAt","nextAction",version,"createdAt","updatedAt")
SELECT 'syn-profit-frontline-1',"organizationId","locationId",'syn-profit-unit-1',"ownerUserId",'INV-ITF/1.0.0','synthetic','POST_RELEASE_VERIFICATION','COMPLETED','{}','{}','{}','{}','{}','{}','{}','{}','{}',release,ready,'{}',frontline,'Synthetic verified readiness',2,acquired,frontline
FROM synthetic_profit_snapshots ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryFrontlineWorkflowEvent"(id,"organizationId","workflowId",version,"fromStage","toStage","fromState","toState","commandType",snapshot,"actorUserId",reason,"correlationId","occurredAt")
SELECT 'syn-profit-frontline-release-1',"organizationId",'syn-profit-frontline-1',1,'FRONTLINE_RELEASE_REVIEW','FRONTLINE_READY','ACTIVE','ACTIVE','AUTHORIZE_RELEASE',release,"ownerUserId",'Synthetic release','syn-profit-frontline-release-1',authorized FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryFrontlineWorkflowEvent"(id,"organizationId","workflowId",version,"fromStage","toStage","fromState","toState","commandType",snapshot,"actorUserId",reason,"correlationId","occurredAt")
SELECT 'syn-profit-frontline-verify-1',"organizationId",'syn-profit-frontline-1',2,'FRONTLINE_READY','POST_RELEASE_VERIFICATION','ACTIVE','COMPLETED','POST_RELEASE_VERIFY',ready,"ownerUserId",'Synthetic observed readiness','syn-profit-frontline-verify-1',frontline FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryRetailCompletion"(id,"organizationId","locationId","inventoryUnitId","ownerUserId","workflowVersion","policyVersion",stage,"operatingState","availabilitySnapshot","reservationSnapshot","saleAuthorizationSnapshot","deliveryReadinessSnapshot","deliverySnapshot","unwindSnapshot","reconciliationSnapshot","exceptionSnapshot","targetAt","nextAction",version,"createdAt","updatedAt")
SELECT 'syn-profit-retail-1',"organizationId","locationId",'syn-profit-unit-1',"ownerUserId",'INV-RETAIL/1.0.0','synthetic','DELIVERED_RECONCILED','COMPLETED','{}','{}',sale,'{}',delivery,'{}',reconciliation,'{}',closed,'Synthetic matched delivery',3,sold,closed FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryRetailCompletionEvent"(id,"organizationId","completionId",version,"fromStage","toStage","fromState","toState","commandType",snapshot,"actorUserId",reason,"correlationId","occurredAt")
SELECT 'syn-profit-sale-1',"organizationId",'syn-profit-retail-1',1,'SALE_AUTHORIZATION','DELIVERY_READINESS','ACTIVE','ACTIVE','AUTHORIZE_SALE',sale,"ownerUserId",'Synthetic approved exact price','syn-profit-sale-1',sold FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryRetailCompletionEvent"(id,"organizationId","completionId",version,"fromStage","toStage","fromState","toState","commandType",snapshot,"actorUserId",reason,"correlationId","occurredAt")
SELECT 'syn-profit-delivery-1',"organizationId",'syn-profit-retail-1',2,'SOLD_AWAITING_DELIVERY','RECONCILIATION_HOLD','ACTIVE','WAITING','COMPLETE_DELIVERY',delivery,"ownerUserId",'Synthetic observed delivery','syn-profit-delivery-1',delivered FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
INSERT INTO "InventoryRetailCompletionEvent"(id,"organizationId","completionId",version,"fromStage","toStage","fromState","toState","commandType",snapshot,"actorUserId",reason,"correlationId","occurredAt")
SELECT 'syn-profit-match-1',"organizationId",'syn-profit-retail-1',3,'RECONCILIATION_HOLD','DELIVERED_RECONCILED','WAITING','COMPLETED','RECORD_RECONCILIATION',reconciliation,"ownerUserId",'Synthetic observed acknowledgement','syn-profit-match-1',closed FROM synthetic_profit_snapshots
ON CONFLICT(id) DO NOTHING;
COMMIT;
