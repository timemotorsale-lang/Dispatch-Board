-- CreateTable
CREATE TABLE "RetailProductProvider" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetailProductProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetailProductCatalogEntry" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "providerId" TEXT,
    "pricingMethod" TEXT NOT NULL,
    "priceCents" INTEGER,
    "costCents" INTEGER,
    "pathways" TEXT[],
    "fitment" TEXT NOT NULL,
    "taxBasis" TEXT NOT NULL,
    "installationRequired" BOOLEAN NOT NULL,
    "terms" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetailProductCatalogEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetailProductCase" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "dealId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetailProductCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetailProductAuditEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RetailProductAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetailProductProvider_organizationId_locationId_name_key" ON "RetailProductProvider"("organizationId", "locationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "RetailProductProvider_organizationId_locationId_id_key" ON "RetailProductProvider"("organizationId", "locationId", "id");

-- CreateIndex
CREATE INDEX "RetailProductCatalogEntry_organizationId_locationId_provide_idx" ON "RetailProductCatalogEntry"("organizationId", "locationId", "providerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "RetailProductCatalogEntry_organizationId_locationId_code_key" ON "RetailProductCatalogEntry"("organizationId", "locationId", "code");

-- CreateIndex
CREATE INDEX "RetailProductCase_organizationId_locationId_dealId_idx" ON "RetailProductCase"("organizationId", "locationId", "dealId");

-- CreateIndex
CREATE INDEX "RetailProductAuditEvent_organizationId_locationId_entityTyp_idx" ON "RetailProductAuditEvent"("organizationId", "locationId", "entityType", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "RetailProductAuditEvent_entityType_entityId_revision_key" ON "RetailProductAuditEvent"("entityType", "entityId", "revision");

-- AddForeignKey
ALTER TABLE "RetailProductCatalogEntry" ADD CONSTRAINT "RetailProductCatalogEntry_organizationId_locationId_provid_fkey" FOREIGN KEY ("organizationId", "locationId", "providerId") REFERENCES "RetailProductProvider"("organizationId", "locationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetailProductCase" ADD CONSTRAINT "RetailProductCase_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "DealDeskDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Domain consistency: administrative status is never a signed, paid or delivered disposition.
ALTER TABLE "RetailProductProvider" ADD CONSTRAINT "RetailProductProvider_status_check" CHECK ("revision" >= 1 AND "status" IN ('DRAFT','ACTIVE','INACTIVE') AND ("status" <> 'ACTIVE' OR btrim("reference") <> ''));
ALTER TABLE "RetailProductCatalogEntry" ADD CONSTRAINT "RetailProductCatalogEntry_status_check" CHECK (
    "revision" >= 1 AND "status" IN ('DRAFT','ACTIVE','INACTIVE')
    AND "pricingMethod" IN ('FIXED','QUOTE')
    AND ("priceCents" IS NULL OR "priceCents" >= 0) AND ("costCents" IS NULL OR "costCents" >= 0)
    AND ("pricingMethod" <> 'QUOTE' OR "priceCents" IS NULL)
    AND ("status" <> 'ACTIVE' OR (cardinality("pathways") > 0 AND btrim("taxBasis") <> '' AND btrim("terms") <> '' AND ("pricingMethod" <> 'FIXED' OR "priceCents" IS NOT NULL)))
);
ALTER TABLE "RetailProductCase" ADD CONSTRAINT "RetailProductCase_status_check" CHECK (
    "revision" >= 1 AND "status" IN ('FOLLOW_UP','RESOLVED') AND "kind" IN ('CONTRACT','INSTALLATION','CANCELLATION')
    AND btrim("reference") <> '' AND btrim("notes") <> ''
);
ALTER TABLE "RetailProductAuditEvent" ADD CONSTRAINT "RetailProductAuditEvent_revision_check" CHECK ("revision" >= 1 AND "entityType" IN ('PRODUCT','PROVIDER','CASE'));
