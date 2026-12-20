-- Additive, dormant credential storage. No invitations or grants are seeded.
CREATE TYPE "CollectionsPortalInvitationState" AS ENUM ('PENDING', 'CONSUMED', 'LOCKED', 'REVOKED', 'EXPIRED');
CREATE UNIQUE INDEX "CollectionAccount_id_organizationId_key" ON "CollectionAccount"("id", "organizationId");

CREATE TABLE "CollectionsPortalInvitation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "preparationId" TEXT NOT NULL,
  "contactFingerprint" TEXT NOT NULL,
  "channel" TEXT NOT NULL CHECK ("channel" IN ('EMAIL', 'SMS')),
  "tokenDigest" TEXT,
  "status" "CollectionsPortalInvitationState" NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "revokedAt" TIMESTAMP(3),
  "issuedByUserId" TEXT NOT NULL,
  CONSTRAINT "CollectionsPortalInvitation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_invitation_digest_shape" CHECK ("contactFingerprint" ~ '^[a-f0-9]{64}$' AND ("tokenDigest" IS NULL OR "tokenDigest" ~ '^[a-f0-9]{64}$')),
  CONSTRAINT "portal_invitation_status_digest" CHECK (("status" = 'PENDING') = ("tokenDigest" IS NOT NULL)),
  CONSTRAINT "portal_invitation_time_order" CHECK ("expiresAt" > "createdAt" AND ("consumedAt" IS NULL OR ("consumedAt" >= "createdAt" AND "consumedAt" < "expiresAt")) AND ("revokedAt" IS NULL OR "revokedAt" >= "createdAt")),
  CONSTRAINT "portal_invitation_consumed_state" CHECK ("status" <> 'CONSUMED' OR "consumedAt" IS NOT NULL),
  CONSTRAINT "portal_invitation_revoked_state" CHECK ("status" <> 'REVOKED' OR "revokedAt" IS NOT NULL)
);

CREATE TABLE "CollectionsPortalChallenge" (
  "invitationId" TEXT NOT NULL,
  "keyId" TEXT NOT NULL,
  "codeDigest" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "CollectionsPortalChallenge_pkey" PRIMARY KEY ("invitationId"),
  CONSTRAINT "portal_challenge_attempt_limit" CHECK ("attempts" BETWEEN 0 AND 5),
  CONSTRAINT "portal_challenge_code_shape" CHECK ("codeDigest" IS NULL OR "codeDigest" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "portal_challenge_consumed_state" CHECK ("consumedAt" IS NULL OR ("codeDigest" IS NULL AND "consumedAt" < "expiresAt"))
);

CREATE TABLE "CollectionsPortalGrant" (
  "id" TEXT NOT NULL,
  "invitationId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "CollectionsPortalGrant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_grant_time_order" CHECK ("expiresAt" > "createdAt" AND ("revokedAt" IS NULL OR "revokedAt" >= "createdAt"))
);

CREATE TABLE "CollectionsPortalSession" (
  "id" TEXT NOT NULL,
  "grantId" TEXT NOT NULL,
  "tokenDigest" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "CollectionsPortalSession_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "portal_session_digest_shape" CHECK ("tokenDigest" IS NULL OR "tokenDigest" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "portal_session_revoked_digest" CHECK (("tokenDigest" IS NULL) = ("revokedAt" IS NOT NULL)),
  CONSTRAINT "portal_session_time_order" CHECK ("expiresAt" > "createdAt" AND ("revokedAt" IS NULL OR "revokedAt" >= "createdAt"))
);

CREATE UNIQUE INDEX "CollectionsPortalInvitation_tokenDigest_key" ON "CollectionsPortalInvitation"("tokenDigest");
CREATE INDEX "CollectionsPortalInvitation_org_account_customer_created_idx" ON "CollectionsPortalInvitation"("organizationId", "accountId", "customerId", "createdAt");
CREATE INDEX "CollectionsPortalInvitation_status_expiresAt_idx" ON "CollectionsPortalInvitation"("status", "expiresAt");
CREATE UNIQUE INDEX "CollectionsPortalGrant_invitationId_key" ON "CollectionsPortalGrant"("invitationId");
CREATE INDEX "CollectionsPortalGrant_expiresAt_idx" ON "CollectionsPortalGrant"("expiresAt");
CREATE UNIQUE INDEX "CollectionsPortalSession_tokenDigest_key" ON "CollectionsPortalSession"("tokenDigest");
CREATE INDEX "CollectionsPortalSession_grantId_idx" ON "CollectionsPortalSession"("grantId");
CREATE INDEX "CollectionsPortalSession_expiresAt_idx" ON "CollectionsPortalSession"("expiresAt");

ALTER TABLE "CollectionsPortalInvitation" ADD CONSTRAINT "CollectionsPortalInvitation_customerId_organizationId_fkey" FOREIGN KEY ("customerId", "organizationId") REFERENCES "Customer"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CollectionsPortalInvitation" ADD CONSTRAINT "CollectionsPortalInvitation_accountId_organizationId_fkey" FOREIGN KEY ("accountId", "organizationId") REFERENCES "CollectionAccount"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CollectionsPortalChallenge" ADD CONSTRAINT "CollectionsPortalChallenge_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "CollectionsPortalInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CollectionsPortalGrant" ADD CONSTRAINT "CollectionsPortalGrant_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "CollectionsPortalInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CollectionsPortalSession" ADD CONSTRAINT "CollectionsPortalSession_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "CollectionsPortalGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
