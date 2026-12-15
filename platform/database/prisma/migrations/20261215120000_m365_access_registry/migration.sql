BEGIN;

-- Registro de accesos de Microsoft 365: aplicaciones conocidas del tenant y delegaciones de buzón
-- autorizadas. Aditiva: no toca tablas existentes. Las decisiones quedan además en la auditoría.
CREATE TABLE "m365_applications" (
    "tenant_id" TEXT NOT NULL,
    "app_id" UUID NOT NULL,
    "service_principal_id" UUID,
    "display_name" VARCHAR(256),
    "publisher" VARCHAR(256),
    "owner_tenant_id" UUID,
    "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
    "present" BOOLEAN NOT NULL DEFAULT TRUE,
    "permissions" JSONB NOT NULL DEFAULT '[]',
    "approved_permissions" JSONB NOT NULL DEFAULT '[]',
    "status" VARCHAR(16) NOT NULL,
    "approval_source" VARCHAR(16),
    "review_reason" VARCHAR(32),
    "source" VARCHAR(16) NOT NULL,
    "reason" VARCHAR(500),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "notified_at" TIMESTAMPTZ(3),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" TEXT NOT NULL,
    CONSTRAINT "m365_applications_pkey" PRIMARY KEY ("tenant_id", "app_id"),
    CONSTRAINT "m365_applications_status_valid" CHECK ("status" IN ('new', 'approved', 'blocked')),
    CONSTRAINT "m365_applications_approval_valid" CHECK (
        ("status" = 'approved') = ("approval_source" IS NOT NULL)
        AND ("approval_source" IS NULL OR "approval_source" IN ('baseline', 'microsoft', 'review'))
    ),
    CONSTRAINT "m365_applications_review_valid" CHECK (
        "review_reason" IS NULL OR "review_reason" IN ('first_seen', 'permissions_added', 'replaced')
    ),
    CONSTRAINT "m365_applications_source_valid" CHECK ("source" IN ('graph', 'import', 'audit', 'manual')),
    CONSTRAINT "m365_applications_revision_positive" CHECK ("revision" >= 1),
    CONSTRAINT "m365_applications_permissions_bounded" CHECK (
        jsonb_typeof("permissions") = 'array' AND jsonb_typeof("approved_permissions") = 'array'
        AND pg_column_size("permissions") <= 200000 AND pg_column_size("approved_permissions") <= 200000
    ),
    CONSTRAINT "m365_applications_identity_bounded" CHECK (
        char_length("tenant_id") BETWEEN 1 AND 128 AND char_length("updated_by") BETWEEN 1 AND 256
    )
);

CREATE INDEX "m365_applications_tenant_status_idx"
    ON "m365_applications" ("tenant_id", "status", "last_seen_at" DESC);

CREATE TABLE "m365_mailbox_delegations" (
    "tenant_id" TEXT NOT NULL,
    "delegate" VARCHAR(320) NOT NULL,
    "mailbox" VARCHAR(320) NOT NULL,
    "rights" TEXT[] NOT NULL DEFAULT '{}',
    "status" VARCHAR(16) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "approver" VARCHAR(320),
    "reason" VARCHAR(500),
    "decided_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" TEXT NOT NULL,
    CONSTRAINT "m365_mailbox_delegations_pkey" PRIMARY KEY ("tenant_id", "delegate", "mailbox"),
    CONSTRAINT "m365_mailbox_delegations_status_valid" CHECK ("status" IN ('pending', 'approved', 'revoked')),
    -- Sin aprobador, motivo y fecha no hay autorización.
    CONSTRAINT "m365_mailbox_delegations_approval_complete" CHECK (
        "status" <> 'approved'
        OR ("approver" IS NOT NULL AND char_length(btrim("reason")) >= 3 AND "reason" IS NOT NULL AND "decided_at" IS NOT NULL)
    ),
    -- Pares exactos en minúsculas: ni comodines ni un usuario delegado de sí mismo.
    CONSTRAINT "m365_mailbox_delegations_pair_valid" CHECK (
        "delegate" = lower("delegate") AND "mailbox" = lower("mailbox") AND "delegate" <> "mailbox"
        AND position('*' in "delegate" || "mailbox") = 0
        AND position('@' in "delegate") > 1 AND position('@' in "mailbox") > 1
    ),
    CONSTRAINT "m365_mailbox_delegations_source_valid" CHECK ("source" IN ('graph', 'import', 'audit', 'manual')),
    CONSTRAINT "m365_mailbox_delegations_rights_bounded" CHECK (cardinality("rights") <= 20),
    CONSTRAINT "m365_mailbox_delegations_revision_positive" CHECK ("revision" >= 1),
    CONSTRAINT "m365_mailbox_delegations_identity_bounded" CHECK (
        char_length("tenant_id") BETWEEN 1 AND 128 AND char_length("updated_by") BETWEEN 1 AND 256
    )
);

CREATE INDEX "m365_mailbox_delegations_tenant_status_idx"
    ON "m365_mailbox_delegations" ("tenant_id", "status", "last_seen_at" DESC);

-- Estado de la sincronización: línea base, última lectura completa y lease del proceso que la hace.
CREATE TABLE "m365_registry_state" (
    "tenant_id" TEXT NOT NULL,
    "baseline_at" TIMESTAMPTZ(3),
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_source" VARCHAR(16),
    "last_error_code" VARCHAR(64),
    "lease_owner" TEXT,
    "lease_until" TIMESTAMPTZ(3),
    CONSTRAINT "m365_registry_state_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "m365_registry_state_source_valid" CHECK ("last_source" IS NULL OR "last_source" IN ('graph', 'import'))
);

COMMIT;
