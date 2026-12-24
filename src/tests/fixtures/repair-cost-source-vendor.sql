BEGIN;
DO $$ BEGIN
  IF current_database() <> 'dispatch_collections_nhtsa_fixture' OR NOT EXISTS (
    SELECT 1 FROM "RepairOrder" ro JOIN "Vehicle" v ON v.id = ro."vehicleId" AND v."organizationId" = ro."organizationId"
    WHERE ro.id = 'syn-effectiveness-ro' AND ro."repairOrderNumber" = 'SYN-EFFECTIVENESS-RO' AND ro."closedAt" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'This fixture requires the isolated synthetic repair-effectiveness database.';
  END IF;
END $$;

-- Synthetic $20 outside service, independent of parts and labor fixtures.
INSERT INTO "Vendor"(id,"organizationId","vendorNumber",name,"normalizedName",category,status,"updatedAt")
SELECT 'syn-cost-vendor',"organizationId",'SYN-COST-SVC','Synthetic outside service','synthetic outside service','RECON_REPAIR_VENDOR','ACTIVE',now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "VendorWorkJob"(id,"organizationId","vendorId","jobNumber","vehicleReference","workType","workDescription","serviceDate",amount,status,"createdByUserId","updatedAt")
SELECT 'syn-cost-vendor-work',"organizationId",'syn-cost-vendor','SYN-COST-SVC-WORK','SYN-EFFECTIVENESS-RO','Repair','Synthetic outside service',("closedAt"-interval '2 hours')::date,20.00,'INVOICED',"ownerUserId",now()
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "VendorBillingWorkReview"(id,"organizationId","vendorId","workJobId","vehicleId","identityBasis","repairOrderId","approvedAmountCents",accepted,"scopeSnapshot","evidenceReference","reviewedById","reviewedAt")
SELECT 'syn-cost-vendor-review',ro."organizationId",j."vendorId",j.id,ro."vehicleId",'REGISTRY',ro.id,2000,true,
  jsonb_build_object('vehicleReference',j."vehicleReference",'workType',j."workType",'workDescription',j."workDescription",'serviceDate',to_char(j."serviceDate",'YYYY-MM-DD'),'amount','20'),
  'Synthetic service acceptance',ro."ownerUserId",ro."closedAt"-interval '30 minutes'
FROM "RepairOrder" ro JOIN "VendorWorkJob" j ON j.id='syn-cost-vendor-work' AND j."organizationId"=ro."organizationId" AND j."vendorId"='syn-cost-vendor'
WHERE ro.id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "VendorBillingDocument"(id,"organizationId","vendorId",direction,kind,number,"normalizedNumber",title,"issueDate","dueDate","amountCents","taxCents",status,"sourceReference","createdById","approvedById","createdAt")
SELECT 'syn-cost-vendor-bill',"organizationId",'syn-cost-vendor','PAYABLE','INVOICE','SYN-SVC-ONE','syn-svc-one','Synthetic repair service invoice',
  ("closedAt"-interval '20 minutes')::date,("closedAt"+interval '30 days')::date,2000,0,'POSTED','Synthetic service invoice',"ownerUserId","ownerUserId","closedAt"-interval '20 minutes'
FROM "RepairOrder" WHERE id='syn-effectiveness-ro' ON CONFLICT(id) DO NOTHING;

INSERT INTO "VendorBillingLine"(id,"organizationId","vendorId","documentId",description,"amountCents","workJobId","purchaseItem","purchaseAccount")
SELECT 'syn-cost-vendor-line',"organizationId","vendorId",id,'Synthetic outside service',2000,'syn-cost-vendor-work','repair','5100'
FROM "VendorBillingDocument" WHERE id='syn-cost-vendor-bill' ON CONFLICT(id) DO NOTHING;

INSERT INTO "VendorBillingDueItem"(id,"organizationId","vendorId","documentId","periodKey","dueDate","amountCents")
SELECT 'syn-cost-vendor-due',"organizationId","vendorId",id,'invoice',"dueDate","amountCents"
FROM "VendorBillingDocument" WHERE id='syn-cost-vendor-bill' ON CONFLICT(id) DO NOTHING;
COMMIT;
