CREATE TABLE "AccountingShadowClose" (
  "organizationId" TEXT NOT NULL,
  "id" TEXT NOT NULL,
  "through" DATE NOT NULL,
  "closedBy" TEXT NOT NULL,
  "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewReference" TEXT NOT NULL,
  "reopenedBy" TEXT,
  "reopenedAt" TIMESTAMP(3),
  "reopenReason" TEXT,
  CONSTRAINT "AccountingShadowClose_pkey" PRIMARY KEY ("organizationId", "id"),
  CONSTRAINT "AccountingShadowClose_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "AccountingShadowClose_audit_check" CHECK (
    ("reopenedBy" IS NULL AND "reopenedAt" IS NULL AND "reopenReason" IS NULL)
    OR ("reopenedBy" IS NOT NULL AND "reopenedAt" IS NOT NULL AND length(trim("reopenReason")) >= 12 AND "reopenReason" IS NOT NULL)
  )
);
CREATE INDEX "AccountingShadowClose_organizationId_through_idx" ON "AccountingShadowClose" ("organizationId", "through");

CREATE FUNCTION accounting_shadow_guard_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_through date;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Shadow close history cannot be deleted'; END IF;
  PERFORM 1 FROM "Organization" WHERE "id" = NEW."organizationId" FOR NO KEY UPDATE;
  SELECT MAX("through") INTO active_through FROM "AccountingShadowClose"
    WHERE "organizationId" = NEW."organizationId" AND "reopenedAt" IS NULL;
  IF TG_OP = 'INSERT' THEN
    IF NEW."through" >= date_trunc('month', timezone('America/Chicago', now()))::date
        OR NEW."through" <> (date_trunc('month', NEW."through"::timestamp) + INTERVAL '1 month - 1 day')::date THEN
      RAISE EXCEPTION 'Choose the ending date of a completed calendar month';
    END IF;
    IF NEW."reopenedAt" IS NOT NULL OR (active_through IS NOT NULL AND NEW."through" <= active_through)
        OR length(trim(NEW."reviewReference")) < 12 THEN
      RAISE EXCEPTION 'A shadow close must extend the current close and record what was reviewed';
    END IF;
    IF EXISTS (SELECT 1 FROM "AccountingShadowJournal" WHERE "organizationId" = NEW."organizationId"
        AND "status" = 'DRAFT' AND "postingDate" <= NEW."through") THEN
      RAISE EXCEPTION 'Resolve drafts dated through this period before locking';
    END IF;
  ELSIF OLD."reopenedAt" IS NOT NULL OR NEW."reopenedAt" IS NULL OR OLD."through" IS DISTINCT FROM active_through
      OR (to_jsonb(NEW) - ARRAY['reopenedBy','reopenedAt','reopenReason']) <> (to_jsonb(OLD) - ARRAY['reopenedBy','reopenedAt','reopenReason']) THEN
    RAISE EXCEPTION 'Only the newest active close can be reopened, without changing the original evidence';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_guard_period BEFORE INSERT OR UPDATE OR DELETE ON "AccountingShadowClose"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_guard_period();

CREATE FUNCTION accounting_shadow_check_journal_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "Organization" WHERE "id" = NEW."organizationId" FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM "AccountingShadowClose" WHERE "organizationId" = NEW."organizationId"
      AND "reopenedAt" IS NULL AND "through" >= NEW."postingDate") THEN
    RAISE EXCEPTION 'This shadow ledger period is locked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_check_journal_period BEFORE INSERT OR UPDATE ON "AccountingShadowJournal"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_check_journal_period();
