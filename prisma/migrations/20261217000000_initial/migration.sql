-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('ADMIN', 'MANAGER', 'VIEWER');
CREATE TYPE "ContactStatus" AS ENUM ('UNVERIFIED', 'OPTED_IN', 'UNSUBSCRIBED', 'COMPLAINED', 'BOUNCED', 'SMS_STOPPED');
CREATE TYPE "Channel" AS ENUM ('EMAIL', 'SMS');
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'QUEUED', 'SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED');
CREATE TYPE "RecipientStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'FAILED', 'BOUNCED', 'COMPLAINED', 'UNSUBSCRIBED');
CREATE TYPE "EventType" AS ENUM ('SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'OPEN', 'CLICK', 'UNSUBSCRIBE', 'STOP', 'REJECT');
CREATE TYPE "ConsentType" AS ENUM ('INFORMATION', 'PROCESSING_CONTACT');
CREATE TYPE "SuppressionReason" AS ENUM ('UNSUBSCRIBE', 'COMPLAINT', 'HARD_BOUNCE', 'SMS_STOP', 'MANUAL');
CREATE TYPE "AlertLevel" AS ENUM ('INFO', 'WARNING', 'CRITICAL');
CREATE TYPE "ImportStatus" AS ENUM ('PROCESSING', 'COMPLETED', 'FAILED');
CREATE TYPE "SenderAuthStatus" AS ENUM ('UNKNOWN', 'PENDING', 'VERIFIED', 'FAILED');

CREATE TABLE "users" (
  "id" TEXT NOT NULL, "email" TEXT NOT NULL, "name" TEXT NOT NULL, "passwordHash" TEXT NOT NULL,
  "role" "UserRole" NOT NULL DEFAULT 'VIEWER', "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE INDEX "users_role_active_idx" ON "users"("role", "active");

CREATE TABLE "contacts" (
  "id" TEXT NOT NULL, "email" TEXT, "phone" TEXT, "firstName" TEXT, "lastName" TEXT,
  "source" TEXT NOT NULL, "legalBasis" TEXT NOT NULL, "status" "ContactStatus" NOT NULL DEFAULT 'UNVERIFIED',
  "optedInAt" TIMESTAMP(3), "optInProofRef" TEXT, "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "contacts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "contacts_email_key" ON "contacts"("email");
CREATE UNIQUE INDEX "contacts_phone_key" ON "contacts"("phone");
CREATE INDEX "contacts_status_createdAt_idx" ON "contacts"("status", "createdAt");
CREATE INDEX "contacts_source_idx" ON "contacts"("source");

CREATE TABLE "contact_lists" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_lists_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "contact_lists_name_key" ON "contact_lists"("name");
CREATE TABLE "list_members" (
  "listId" TEXT NOT NULL, "contactId" TEXT NOT NULL, "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "list_members_pkey" PRIMARY KEY ("listId", "contactId"),
  CONSTRAINT "list_members_listId_fkey" FOREIGN KEY ("listId") REFERENCES "contact_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "list_members_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "list_members_contactId_idx" ON "list_members"("contactId");

CREATE TABLE "import_batches" (
  "id" TEXT NOT NULL, "filename" TEXT NOT NULL, "source" TEXT NOT NULL, "legalBasis" TEXT NOT NULL,
  "status" "ImportStatus" NOT NULL DEFAULT 'PROCESSING', "totalRows" INTEGER NOT NULL DEFAULT 0,
  "importedRows" INTEGER NOT NULL DEFAULT 0, "rejectedRows" INTEGER NOT NULL DEFAULT 0, "duplicateRows" INTEGER NOT NULL DEFAULT 0,
  "report" JSONB, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "import_batches_createdAt_idx" ON "import_batches"("createdAt");

CREATE TABLE "sending_domains" (
  "id" TEXT NOT NULL, "domain" TEXT NOT NULL, "dkimStatus" "SenderAuthStatus" NOT NULL DEFAULT 'UNKNOWN',
  "spfStatus" "SenderAuthStatus" NOT NULL DEFAULT 'UNKNOWN', "dmarcStatus" "SenderAuthStatus" NOT NULL DEFAULT 'UNKNOWN',
  "returnPath" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sending_domains_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sending_domains_domain_key" ON "sending_domains"("domain");
CREATE TABLE "sender_identities" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "email" TEXT NOT NULL, "dailyLimit" INTEGER NOT NULL DEFAULT 200,
  "domainId" TEXT NOT NULL, "active" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "sender_identities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sender_identities_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "sending_domains"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "sender_identities_email_key" ON "sender_identities"("email");
CREATE INDEX "sender_identities_domainId_active_idx" ON "sender_identities"("domainId", "active");

CREATE TABLE "email_templates" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "subject" TEXT NOT NULL, "html" TEXT NOT NULL, "plainText" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_templates_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "campaigns" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "channel" "Channel" NOT NULL, "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
  "subject" TEXT, "content" TEXT, "scheduledAt" TIMESTAMP(3), "timeZone" TEXT NOT NULL DEFAULT 'Europe/Paris',
  "throttlePerMinute" INTEGER NOT NULL DEFAULT 60, "senderId" TEXT, "templateId" TEXT, "listId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaigns_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "sender_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "campaigns_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "email_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "campaigns_listId_fkey" FOREIGN KEY ("listId") REFERENCES "contact_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "campaigns_status_scheduledAt_idx" ON "campaigns"("status", "scheduledAt");
CREATE INDEX "campaigns_channel_createdAt_idx" ON "campaigns"("channel", "createdAt");
CREATE TABLE "campaign_recipients" (
  "id" TEXT NOT NULL, "campaignId" TEXT NOT NULL, "contactId" TEXT NOT NULL, "channel" "Channel" NOT NULL,
  "status" "RecipientStatus" NOT NULL DEFAULT 'QUEUED', "providerId" TEXT, "errorCode" TEXT,
  "sentAt" TIMESTAMP(3), "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "campaign_recipients_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "campaign_recipients_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "campaign_recipients_campaignId_contactId_channel_key" ON "campaign_recipients"("campaignId", "contactId", "channel");
CREATE INDEX "campaign_recipients_campaignId_status_idx" ON "campaign_recipients"("campaignId", "status");
CREATE INDEX "campaign_recipients_contactId_idx" ON "campaign_recipients"("contactId");

CREATE TABLE "sms_providers" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "provider" TEXT NOT NULL, "enabled" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sms_providers_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "sms_senders" (
  "id" TEXT NOT NULL, "sender" TEXT NOT NULL, "declarationStatus" "SenderAuthStatus" NOT NULL DEFAULT 'UNKNOWN', "providerId" TEXT NOT NULL,
  CONSTRAINT "sms_senders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sms_senders_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "sms_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "consent_text_versions" (
  "id" TEXT NOT NULL, "version" INTEGER NOT NULL, "informationText" TEXT NOT NULL, "processingText" TEXT NOT NULL,
  "partnerNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "consent_text_versions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "consent_text_versions_version_key" ON "consent_text_versions"("version");
CREATE TABLE "consent_proofs" (
  "id" TEXT NOT NULL, "contactId" TEXT NOT NULL, "campaignId" TEXT, "channel" "Channel" NOT NULL,
  "consentType" "ConsentType" NOT NULL, "textVersionId" TEXT NOT NULL, "textSnapshot" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "ipAddress" TEXT NOT NULL, "userAgent" TEXT NOT NULL,
  "tokenUsed" TEXT NOT NULL, "recordHash" TEXT NOT NULL, "previousHash" TEXT,
  CONSTRAINT "consent_proofs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "consent_proofs_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "consent_proofs_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "consent_proofs_textVersionId_fkey" FOREIGN KEY ("textVersionId") REFERENCES "consent_text_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "consent_proofs_recordHash_key" ON "consent_proofs"("recordHash");
CREATE INDEX "consent_proofs_contactId_occurredAt_idx" ON "consent_proofs"("contactId", "occurredAt");
CREATE INDEX "consent_proofs_campaignId_idx" ON "consent_proofs"("campaignId");

CREATE TABLE "suppression_list" (
  "id" TEXT NOT NULL, "contactId" TEXT, "email" TEXT, "phone" TEXT,
  "reason" "SuppressionReason" NOT NULL, "details" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "suppression_list_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "suppression_list_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "suppression_list_email_idx" ON "suppression_list"("email");
CREATE INDEX "suppression_list_phone_idx" ON "suppression_list"("phone");
CREATE INDEX "suppression_list_contactId_idx" ON "suppression_list"("contactId");

CREATE TABLE "events" (
  "id" TEXT NOT NULL, "type" "EventType" NOT NULL, "channel" "Channel" NOT NULL, "campaignId" TEXT, "contactId" TEXT,
  "sender" TEXT, "recipientDomain" TEXT, "metadata" JSONB, "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "events_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "events_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "events_campaignId_type_occurredAt_idx" ON "events"("campaignId", "type", "occurredAt");
CREATE INDEX "events_contactId_occurredAt_idx" ON "events"("contactId", "occurredAt");
CREATE INDEX "events_type_occurredAt_idx" ON "events"("type", "occurredAt");

CREATE TABLE "alerts" (
  "id" TEXT NOT NULL, "title" TEXT NOT NULL, "message" TEXT NOT NULL, "level" "AlertLevel" NOT NULL DEFAULT 'INFO',
  "readAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "userId" TEXT,
  CONSTRAINT "alerts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "alerts_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "alerts_level_readAt_createdAt_idx" ON "alerts"("level", "readAt", "createdAt");

CREATE TABLE "audit_log" (
  "id" TEXT NOT NULL, "userId" TEXT, "action" TEXT NOT NULL, "entity" TEXT NOT NULL, "entityId" TEXT,
  "metadata" JSONB, "ipAddress" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_log_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "audit_log_userId_createdAt_idx" ON "audit_log"("userId", "createdAt");
CREATE INDEX "audit_log_entity_entityId_idx" ON "audit_log"("entity", "entityId");

-- Keep consent evidence append-only at the database boundary as well as in application services.
CREATE FUNCTION "reject_consent_proof_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent_proofs are immutable; append a new proof instead';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "consent_proofs_immutable"
BEFORE UPDATE OR DELETE ON "consent_proofs"
FOR EACH ROW EXECUTE FUNCTION "reject_consent_proof_mutation"();

-- Campaign-specific SMS gateway and sender configuration.
ALTER TABLE "campaigns" ADD COLUMN "smsProviderId" TEXT;
ALTER TABLE "campaigns" ADD COLUMN "smsSenderId" TEXT;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_smsProviderId_fkey" FOREIGN KEY ("smsProviderId") REFERENCES "sms_providers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_smsSenderId_fkey" FOREIGN KEY ("smsSenderId") REFERENCES "sms_senders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "rate_limit_buckets" (
  "key" TEXT NOT NULL, "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "count" INTEGER NOT NULL DEFAULT 0, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "rate_limit_buckets_windowStartedAt_idx" ON "rate_limit_buckets"("windowStartedAt");

CREATE FUNCTION "reject_consent_text_version_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'consent_text_versions are immutable; create a new version instead';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "consent_text_versions_immutable"
BEFORE UPDATE OR DELETE ON "consent_text_versions"
FOR EACH ROW EXECUTE FUNCTION "reject_consent_text_version_mutation"();

ALTER TABLE "sender_identities"
  ADD COLUMN "warmupEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "warmupStartedAt" TIMESTAMP(3),
  ADD COLUMN "warmupBase" INTEGER NOT NULL DEFAULT 200,
  ADD COLUMN "warmupMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 2,
  ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "segments" (
  "id" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT, "criteria" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "segments_name_key" ON "segments"("name");
CREATE INDEX "segments_createdAt_idx" ON "segments"("createdAt");
ALTER TABLE "campaigns" ADD COLUMN "segmentId" TEXT;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "segments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_exactly_one_target_check" CHECK (num_nonnulls("listId", "segmentId") = 1);
