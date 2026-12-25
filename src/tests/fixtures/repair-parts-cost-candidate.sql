BEGIN;
-- Never execute against a business database. Requires repair-cost-review.sql first.
DO $$ BEGIN
  IF current_database() <> 'dispatch_collections_nhtsa_fixture' OR NOT EXISTS (
    SELECT 1 FROM "RepairOrder" r
    JOIN "RepairJob" j ON j."repairOrderId"=r.id AND j.id='syn-eff-job' AND j."organizationId"=r."organizationId"
    JOIN "ServiceInvoicePackage" p ON p."repairOrderId"=r.id AND p.id='syn-eff-invoice' AND p."organizationId"=r."organizationId"
    JOIN "PartCustodyEvent" i ON i."repairJobId"=j.id AND i.id='syn-cost-install' AND i."organizationId"=r."organizationId"
    JOIN "Part" part ON part.id=i."partId" AND part."organizationId"=r."organizationId"
    WHERE r.id='syn-effectiveness-ro' AND r."repairOrderNumber"='SYN-EFFECTIVENESS-RO'
      AND r.stage='CLOSED' AND j.status='QC_PASSED' AND p."installedPartsCostCents"=6000
      AND i.type='INSTALL' AND i.quantity=1 AND i."unitCostCents"=6000 AND part.id='syn-cost-part'
      AND part."partNumber"='SYN-COST-PART' AND (
        (i."sourceType"='SYNTHETIC' AND i."sourceId"='syn-cost-install') OR
        (i."sourceType"='PART_RECEIPT_LINE' AND i."sourceId"='syn-cost-receipt:0:syn-cost-install')
      )
  ) THEN RAISE EXCEPTION 'Isolated synthetic repair-cost fixture is required.'; END IF;
END $$;

-- Exact receipt provenance, distinct from the $60.00 stock valuation.
INSERT INTO "PartStockLocation" (id,"organizationId","locationId",code,name,type,"updatedAt")
SELECT 'syn-cost-bin',"organizationId","locationId",'SYN-COST-BIN','Synthetic cost bin','BIN',now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "PartVendor" (id,"organizationId",code,name,"paymentTerms","defaultWarranty","defaultReturnTerms","createdByUserId","updatedAt")
SELECT 'syn-cost-vendor',"organizationId",'SYN-COST-VENDOR','Synthetic supplier','Synthetic','Synthetic','Synthetic',"ownerUserId",now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "RepairPartDemand" (id,"organizationId","repairOrderId","repairJobId","repairJobReference","partId","quantityRequired","requiredAt",status,"createdByUserId","updatedAt")
SELECT 'syn-cost-demand',"organizationId",id,'syn-eff-job','SYN-EFF-JOB','syn-cost-part',1,"closedAt"-interval '3 hours','RELEASED',"ownerUserId",now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "PartRequisition" (id,"organizationId","demandId",status,"requiredAt",quantity,"comparisonSnapshot","createdByUserId",reason,"updatedAt")
SELECT 'syn-cost-requisition',"organizationId",'syn-cost-demand','ORDERED',"closedAt"-interval '3 hours',1,'[]',"ownerUserId",'Synthetic fixture',now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "PartPurchaseOrder" (id,"organizationId","locationId","vendorId","requisitionId","purchaseOrderNumber",status,lines,"orderedTotalCents","receivedTotalCents","createdByUserId",reason,"issuedAt","updatedAt")
SELECT 'syn-cost-po',"organizationId","locationId",'syn-cost-vendor','syn-cost-requisition','SYN-PO-COST-001','RECEIVED','[{"partId":"syn-cost-part","quantity":1,"unitCostCents":6500}]',6500,6500,"ownerUserId",'Synthetic fixture',"closedAt"-interval '5 hours',now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "PartReceipt" (id,"organizationId","purchaseOrderId","stockLocationId","packingSource","invoiceReference",lines,"receivedByUserId",reason,"receivedAt")
SELECT 'syn-cost-receipt',"organizationId",'syn-cost-po','syn-cost-bin','SYN-PACK-COST-001','SYN-SUPPLIER-001','[{"partId":"syn-cost-part","quantity":1,"unitCostCents":6500,"damagedQuantity":0}]',"ownerUserId",'Synthetic fixture',"closedAt"-interval '3 hours'
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

UPDATE "PartCustodyEvent" SET "sourceType"='PART_RECEIPT_LINE',"sourceId"='syn-cost-receipt:0:syn-cost-install',"fromStockLocationId"='syn-cost-bin'
WHERE id='syn-cost-install' AND "repairJobId"='syn-eff-job' AND "partId"='syn-cost-part' AND type='INSTALL' AND quantity=1 AND "unitCostCents"=6000;

-- If a stale synthetic row conflicts, rollback instead of silently producing a false positive.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "PartCustodyEvent" i
    JOIN "RepairJob" j ON j.id=i."repairJobId"
    JOIN "RepairOrder" ro ON ro.id=j."repairOrderId"
    JOIN "PartReceipt" r ON r.id='syn-cost-receipt' AND r."organizationId"=ro."organizationId" AND r."receivedAt"<=i."occurredAt"
    JOIN "PartStockLocation" b ON b.id=r."stockLocationId" AND b.id=i."fromStockLocationId" AND b."locationId"=ro."locationId"
    JOIN "PartPurchaseOrder" po ON po.id=r."purchaseOrderId" AND po.id='syn-cost-po' AND po."organizationId"=ro."organizationId" AND po."locationId"=ro."locationId"
    JOIN "PartRequisition" req ON req.id=po."requisitionId" AND req.id='syn-cost-requisition' AND req."organizationId"=ro."organizationId"
    JOIN "RepairPartDemand" d ON d.id=req."demandId" AND d.id='syn-cost-demand' AND d."organizationId"=ro."organizationId" AND d."repairOrderId"=ro.id AND d."repairJobId"=j.id AND d."partId"=i."partId"
    WHERE i.id='syn-cost-install' AND ro.id='syn-effectiveness-ro' AND i."unitCostCents"=6000
      AND i."sourceId"='syn-cost-receipt:0:syn-cost-install' AND i."sourceType"='PART_RECEIPT_LINE'
      AND r."invoiceReference"='SYN-SUPPLIER-001' AND po."purchaseOrderNumber"='SYN-PO-COST-001'
      AND r.lines::jsonb='[{"partId":"syn-cost-part","quantity":1,"unitCostCents":6500,"damagedQuantity":0}]'::jsonb
  ) THEN RAISE EXCEPTION 'Synthetic supplier cost fixture does not match expected references.'; END IF;
END $$;
COMMIT;
