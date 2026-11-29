CREATE TABLE "AccountingShadowJournal" (
  "organizationId" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "postingDate" DATE NOT NULL,
  "description" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedBy" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "reversalOfId" TEXT,
  CONSTRAINT "AccountingShadowJournal_pkey" PRIMARY KEY ("organizationId", "id"),
  CONSTRAINT "AccountingShadowJournal_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AccountingShadowJournal_reversal_fkey" FOREIGN KEY ("organizationId", "reversalOfId") REFERENCES "AccountingShadowJournal"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AccountingShadowJournal_state_check" CHECK (
    ("status" = 'DRAFT' AND "resolvedBy" IS NULL AND "resolvedAt" IS NULL AND "reversalOfId" IS NULL)
    OR ("status" IN ('POSTED', 'DISCARDED') AND "resolvedBy" IS NOT NULL AND "resolvedAt" IS NOT NULL
      AND ("status" = 'POSTED' OR "reversalOfId" IS NULL))
  )
);
CREATE UNIQUE INDEX "AccountingShadowJournal_organizationId_requestKey_key" ON "AccountingShadowJournal"("organizationId", "requestKey");
CREATE UNIQUE INDEX "AccountingShadowJournal_organizationId_reversalOfId_key" ON "AccountingShadowJournal"("organizationId", "reversalOfId");
CREATE INDEX "AccountingShadowJournal_organizationId_status_postingDate_idx" ON "AccountingShadowJournal"("organizationId", "status", "postingDate");

CREATE TABLE "AccountingShadowLine" (
  "organizationId" TEXT NOT NULL,
  "journalId" TEXT NOT NULL,
  "position" INTEGER NOT NULL,
  "code" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "cents" INTEGER NOT NULL,
  CONSTRAINT "AccountingShadowLine_pkey" PRIMARY KEY ("organizationId", "journalId", "position"),
  CONSTRAINT "AccountingShadowLine_journal_fkey" FOREIGN KEY ("organizationId", "journalId") REFERENCES "AccountingShadowJournal"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AccountingShadowLine_amount_check" CHECK ("cents" > 0 AND "side" IN ('DEBIT', 'CREDIT') AND "position" BETWEEN 1 AND 40)
);

CREATE FUNCTION accounting_shadow_guard_journal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  line_count bigint;
  account_count bigint;
  difference bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Shadow journal history cannot be deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Start with a shadow journal draft'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Resolved shadow journals are immutable'; END IF;
  IF (to_jsonb(NEW) - ARRAY['status','resolvedBy','resolvedAt','reversalOfId']) <> (to_jsonb(OLD) - ARRAY['status','resolvedBy','resolvedAt','reversalOfId'])
      OR NEW."status" NOT IN ('POSTED', 'DISCARDED') THEN
    RAISE EXCEPTION 'A draft can only be posted or discarded';
  END IF;
  IF NEW."status" = 'POSTED' THEN
    SELECT count(*), count(DISTINCT "code"), COALESCE(SUM(CASE WHEN "side" = 'DEBIT' THEN "cents" ELSE -"cents" END), 0)
    INTO line_count, account_count, difference
    FROM "AccountingShadowLine" WHERE "organizationId" = NEW."organizationId" AND "journalId" = NEW."id";
    IF line_count < 2 OR account_count < 2 OR difference <> 0 THEN RAISE EXCEPTION 'Shadow journal debits and credits must balance'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_guard_journal BEFORE INSERT OR UPDATE OR DELETE ON "AccountingShadowJournal"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_guard_journal();

CREATE FUNCTION accounting_shadow_guard_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE state text;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Shadow journal lines are immutable'; END IF;
  SELECT "status" INTO state FROM "AccountingShadowJournal"
    WHERE "organizationId" = NEW."organizationId" AND "id" = NEW."journalId" FOR UPDATE;
  IF state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'Add lines only to a draft shadow journal'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_guard_line BEFORE INSERT OR UPDATE OR DELETE ON "AccountingShadowLine"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_guard_line();
