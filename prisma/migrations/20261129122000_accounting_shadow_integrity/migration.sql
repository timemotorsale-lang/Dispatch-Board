ALTER TABLE "AccountingShadowLine" ADD CONSTRAINT "AccountingShadowLine_code_check"
  CHECK ("code" IN ('1000','1100','1150','1200','1300','2000','2050','2100','2200','2300','3000',
    '4000','4100','4200','4300','4400','5000','5100','5200','5900'));

CREATE FUNCTION accounting_shadow_guard_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original "AccountingShadowJournal"%ROWTYPE;
BEGIN
  IF NEW."reversalOfId" IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO original FROM "AccountingShadowJournal"
    WHERE "organizationId" = NEW."organizationId" AND "id" = NEW."reversalOfId";
  IF NOT FOUND OR original."status" <> 'POSTED' OR original."reversalOfId" IS NOT NULL
      OR original."postingDate" > NEW."postingDate" THEN
    RAISE EXCEPTION 'A reversal must target an original posted journal and cannot be backdated before it';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (SELECT "position", "code", "side", "cents" FROM "AccountingShadowLine"
          WHERE "organizationId" = NEW."organizationId" AND "journalId" = original."id") a
    FULL JOIN (SELECT "position", "code", "side", "cents" FROM "AccountingShadowLine"
          WHERE "organizationId" = NEW."organizationId" AND "journalId" = NEW."id") b USING ("position")
    WHERE a."code" IS DISTINCT FROM b."code" OR a."cents" IS DISTINCT FROM b."cents"
      OR a."side" IS NOT DISTINCT FROM b."side"
  ) THEN
    RAISE EXCEPTION 'A reversal must offset every line of its original journal';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_shadow_guard_reversal BEFORE UPDATE ON "AccountingShadowJournal"
  FOR EACH ROW EXECUTE FUNCTION accounting_shadow_guard_reversal();
