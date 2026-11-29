CREATE TABLE "AccountingShadowLedgerVersion" (
  "organizationId" TEXT PRIMARY KEY REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revision" BIGINT NOT NULL DEFAULT 0
);
ALTER TABLE "AccountingShadowClose" ADD COLUMN "reviewedRevision" BIGINT;

CREATE FUNCTION accounting_shadow_lock_org(org text, wait_for_lock boolean) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE lock_key bigint := hashtextextended('accounting-shadow:' || org, 0);
BEGIN
  IF wait_for_lock THEN
    PERFORM pg_advisory_xact_lock(lock_key);
  ELSIF NOT pg_try_advisory_xact_lock(lock_key) THEN
    RAISE EXCEPTION 'The shadow ledger changed concurrently; retry this transaction' USING ERRCODE = '40001';
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION accounting_shadow_bump_revision(org text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE current_revision bigint;
BEGIN
  INSERT INTO "AccountingShadowLedgerVersion" ("organizationId","revision") VALUES (org, 1)
  ON CONFLICT ("organizationId") DO UPDATE SET "revision" = "AccountingShadowLedgerVersion"."revision" + 1
  RETURNING "revision" INTO current_revision;
  RETURN current_revision;
END;
$$;

CREATE OR REPLACE FUNCTION accounting_shadow_guard_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE active_through date; new_revision bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Shadow close history cannot be deleted'; END IF;
  PERFORM accounting_shadow_lock_org(NEW."organizationId", false);
  new_revision := accounting_shadow_bump_revision(NEW."organizationId");
  SELECT MAX("through") INTO active_through FROM "AccountingShadowClose"
    WHERE "organizationId" = NEW."organizationId" AND "reopenedAt" IS NULL;
  IF TG_OP = 'INSERT' THEN
    IF NEW."reviewedRevision" IS DISTINCT FROM new_revision - 1 THEN
      RAISE EXCEPTION 'The shadow ledger changed since review';
    END IF;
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

CREATE OR REPLACE FUNCTION accounting_shadow_check_journal_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM accounting_shadow_lock_org(NEW."organizationId", false);
  PERFORM accounting_shadow_bump_revision(NEW."organizationId");
  IF EXISTS (SELECT 1 FROM "AccountingShadowClose" WHERE "organizationId" = NEW."organizationId"
      AND "reopenedAt" IS NULL AND "through" >= NEW."postingDate") THEN
    RAISE EXCEPTION 'This shadow ledger period is locked';
  END IF;
  RETURN NEW;
END;
$$;
