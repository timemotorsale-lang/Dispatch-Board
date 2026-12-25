-- Keep prior version history; infer legacy revision dates from their original Chicago recording day.
ALTER TABLE "PaymentSchedule" ADD COLUMN "effectiveDate" DATE, ADD COLUMN "requestKey" TEXT;
UPDATE "PaymentSchedule" s
SET "effectiveDate" = CASE WHEN s."version" = 1 THEN c."contractDate"
  ELSE (s."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Chicago')::date END
FROM "ServicingContract" c WHERE c."id" = s."contractId";
CREATE UNIQUE INDEX "PaymentSchedule_contractId_requestKey_key" ON "PaymentSchedule"("contractId", "requestKey");
