CREATE TABLE "TmsReconCommunication" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "repairOrderId" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "eventKind" TEXT NOT NULL,
  "eventId" TEXT NOT NULL,
  "recipientHash" TEXT NOT NULL,
  "recipientMasked" TEXT NOT NULL,
  "mode" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "stateReason" TEXT NOT NULL,
  "createdByUserId" TEXT NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "providerMessageId" TEXT,
  "notBeforeAt" TIMESTAMP(3),
  "attemptedAt" TIMESTAMP(3),
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TmsReconCommunication_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TmsReconCommunication_channel_check" CHECK ("channel" IN ('SMS','EMAIL')),
  CONSTRAINT "TmsReconCommunication_attempts_check" CHECK ("attempts" BETWEEN 0 AND 2)
);
CREATE UNIQUE INDEX "TmsReconCommunication_org_event_channel_key" ON "TmsReconCommunication"("organizationId", "eventKind", "eventId", "channel");
CREATE INDEX "TmsReconCommunication_org_location_created_idx" ON "TmsReconCommunication"("organizationId", "locationId", "createdAt");
CREATE INDEX "TmsReconCommunication_org_customer_channel_created_idx" ON "TmsReconCommunication"("organizationId", "customerId", "channel", "createdAt");
CREATE INDEX "TmsReconCommunication_org_location_recipient_state_idx" ON "TmsReconCommunication"("organizationId", "locationId", "recipientHash", "state");
CREATE INDEX "TmsReconCommunication_state_notBeforeAt_idx" ON "TmsReconCommunication"("state", "notBeforeAt");
CREATE UNIQUE INDEX "TmsReconCommunication_org_channel_provider_key" ON "TmsReconCommunication"("organizationId", "channel", "providerMessageId");
CREATE TABLE "TmsReconInboundMessage" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "locationId" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "providerMessageId" TEXT NOT NULL,
  "senderHash" TEXT NOT NULL,
  "senderMasked" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "keyword" TEXT,
  "state" TEXT NOT NULL,
  "repairOrderId" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TmsReconInboundMessage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TmsReconInboundMessage_org_channel_provider_key" ON "TmsReconInboundMessage"("organizationId", "channel", "providerMessageId");
CREATE INDEX "TmsReconInboundMessage_org_location_state_received_idx" ON "TmsReconInboundMessage"("organizationId", "locationId", "state", "receivedAt");
CREATE INDEX "TmsReconInboundMessage_org_channel_sender_keyword_at_idx" ON "TmsReconInboundMessage"("organizationId", "channel", "senderHash", "keyword", "receivedAt");
