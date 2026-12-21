-- V59: classic e-mail integration (IMAP/SMTP per user), one outbox with checks and approvals, mail history
-- linked to clients, contacts and deals. Mailbox passwords are stored AES-256-GCM encrypted by the backend
-- (key in MAIL_SECRET_KEY, never in the database). Mail linked to a client follows the client portfolio.

BEGIN;

CREATE TABLE mail_domains (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    domain          VARCHAR(253) NOT NULL,
    imap_host       VARCHAR(253) NOT NULL,
    imap_port       INT NOT NULL DEFAULT 993,
    imap_security   VARCHAR(10) NOT NULL DEFAULT 'tls',
    smtp_host       VARCHAR(253) NOT NULL,
    smtp_port       INT NOT NULL DEFAULT 587,
    smtp_security   VARCHAR(10) NOT NULL DEFAULT 'starttls',
    allow_self_signed BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mail_domains_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT uq_mail_domains_domain UNIQUE (tenant_id, domain),
    CONSTRAINT chk_mail_domains_security CHECK (imap_security IN ('tls', 'starttls') AND smtp_security IN ('tls', 'starttls')),
    CONSTRAINT chk_mail_domains_ports CHECK (imap_port BETWEEN 1 AND 65535 AND smtp_port BETWEEN 1 AND 65535)
);

CREATE TABLE mailboxes (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    owner_id        UUID NOT NULL,
    domain_id       UUID NOT NULL,
    address         VARCHAR(254) NOT NULL,
    display_name    VARCHAR(150),
    username        VARCHAR(254) NOT NULL,
    secret          TEXT NOT NULL,
    status          VARCHAR(12) NOT NULL DEFAULT 'connected',
    last_error      TEXT,
    last_sync_at    TIMESTAMPTZ(3),
    sync_days       INT NOT NULL DEFAULT 90,
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mailboxes_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT uq_mailboxes_owner UNIQUE (tenant_id, owner_id),
    CONSTRAINT uq_mailboxes_address UNIQUE (tenant_id, address),
    CONSTRAINT fk_mailboxes_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_mailboxes_domain FOREIGN KEY (tenant_id, domain_id) REFERENCES mail_domains (tenant_id, id),
    CONSTRAINT chk_mailboxes_status CHECK (status IN ('connected', 'error', 'disconnected')),
    CONSTRAINT chk_mailboxes_sync_days CHECK (sync_days BETWEEN 1 AND 3650)
);

CREATE TABLE mail_folders (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    mailbox_id      UUID NOT NULL,
    path            VARCHAR(500) NOT NULL,
    role            VARCHAR(10) NOT NULL,
    uid_validity    BIGINT,
    last_uid        BIGINT NOT NULL DEFAULT 0,
    CONSTRAINT uq_mail_folders_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT uq_mail_folders_role UNIQUE (mailbox_id, role),
    CONSTRAINT fk_mail_folders_mailbox FOREIGN KEY (tenant_id, mailbox_id) REFERENCES mailboxes (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_mail_folders_role CHECK (role IN ('inbox', 'sent'))
);

-- Rules for outgoing mail: warn = sender reviews (orange), hold = a manager approves (red).
CREATE TABLE mail_rules (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name            VARCHAR(150) NOT NULL,
    kind            VARCHAR(10) NOT NULL,
    phrases         TEXT[] NOT NULL DEFAULT '{}',
    amount_over     NUMERIC(14, 2),
    action          VARCHAR(5) NOT NULL,
    job_roles       TEXT[] NOT NULL DEFAULT '{}',
    active          BOOLEAN NOT NULL DEFAULT true,
    created_by      UUID REFERENCES users (id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_mail_rules_kind CHECK (kind IN ('phrase', 'amount', 'attachment', 'unknown_recipient')),
    CONSTRAINT chk_mail_rules_action CHECK (action IN ('warn', 'hold')),
    CONSTRAINT chk_mail_rules_amount CHECK (kind <> 'amount' OR amount_over IS NOT NULL),
    CONSTRAINT chk_mail_rules_phrases CHECK (kind <> 'phrase' OR cardinality(phrases) > 0)
);

CREATE TABLE mail_threads (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    subject         VARCHAR(500) NOT NULL DEFAULT '',
    client_id       UUID,
    deal_id         UUID,
    last_message_at TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mail_threads_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT fk_mail_threads_client FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE SET NULL (client_id),
    CONSTRAINT fk_mail_threads_deal FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id) ON DELETE SET NULL (deal_id)
);
CREATE INDEX idx_mail_threads_client ON mail_threads (tenant_id, client_id, last_message_at DESC);
CREATE INDEX idx_mail_threads_deal ON mail_threads (tenant_id, deal_id, last_message_at DESC);

CREATE TABLE mail_messages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    mailbox_id      UUID NOT NULL,
    thread_id       UUID NOT NULL,
    folder          VARCHAR(10) NOT NULL,
    uid             BIGINT,
    direction       VARCHAR(3) NOT NULL,
    message_id      VARCHAR(998),
    in_reply_to     VARCHAR(998),
    refs            TEXT[] NOT NULL DEFAULT '{}',
    from_address    VARCHAR(254),
    from_name       VARCHAR(250),
    to_list         JSONB NOT NULL DEFAULT '[]',
    cc_list         JSONB NOT NULL DEFAULT '[]',
    subject         VARCHAR(500) NOT NULL DEFAULT '',
    sent_at         TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    text_body       TEXT,
    html_body       TEXT,
    snippet         VARCHAR(300) NOT NULL DEFAULT '',
    seen            BOOLEAN NOT NULL DEFAULT false,
    client_id       UUID,
    contact_id      UUID,
    deal_id         UUID,
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mail_messages_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT fk_mail_messages_mailbox FOREIGN KEY (tenant_id, mailbox_id) REFERENCES mailboxes (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_mail_messages_thread FOREIGN KEY (tenant_id, thread_id) REFERENCES mail_threads (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_mail_messages_client FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE SET NULL (client_id),
    CONSTRAINT fk_mail_messages_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE SET NULL,
    CONSTRAINT fk_mail_messages_deal FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id) ON DELETE SET NULL (deal_id),
    CONSTRAINT chk_mail_messages_folder CHECK (folder IN ('inbox', 'sent')),
    CONSTRAINT chk_mail_messages_direction CHECK (direction IN ('in', 'out'))
);
CREATE UNIQUE INDEX uq_mail_messages_uid ON mail_messages (mailbox_id, folder, uid) WHERE uid IS NOT NULL;
CREATE INDEX idx_mail_messages_mailbox ON mail_messages (mailbox_id, folder, sent_at DESC);
CREATE INDEX idx_mail_messages_thread ON mail_messages (thread_id, sent_at);
CREATE INDEX idx_mail_messages_message_id ON mail_messages (tenant_id, message_id);
CREATE INDEX idx_mail_messages_client ON mail_messages (tenant_id, client_id, sent_at DESC);

-- One outbox for every mail Agera sends (Mail, replies, proposals, stores, mail merge, Agera.email).
CREATE TABLE mail_outbox (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    mailbox_id      UUID NOT NULL,
    created_by      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    source          VARCHAR(12) NOT NULL DEFAULT 'compose',
    to_list         JSONB NOT NULL,
    cc_list         JSONB NOT NULL DEFAULT '[]',
    subject         VARCHAR(500) NOT NULL,
    text_body       TEXT NOT NULL,
    reply_to_message_id UUID,
    thread_id       UUID,
    client_id       UUID,
    deal_id         UUID,
    status          VARCHAR(10) NOT NULL DEFAULT 'checking',
    findings        JSONB NOT NULL DEFAULT '[]',
    approver_ids    UUID[] NOT NULL DEFAULT '{}',
    decided_by      UUID REFERENCES users (id) ON DELETE SET NULL,
    decided_at      TIMESTAMPTZ(3),
    decision_comment TEXT,
    attempts        INT NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ(3),
    last_error      TEXT,
    message_id      VARCHAR(998),
    sent_message_id UUID,
    sent_at         TIMESTAMPTZ(3),
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mail_outbox_tenant_id_id UNIQUE (tenant_id, id),
    CONSTRAINT fk_mail_outbox_mailbox FOREIGN KEY (tenant_id, mailbox_id) REFERENCES mailboxes (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_mail_outbox_client FOREIGN KEY (tenant_id, client_id) REFERENCES clients (tenant_id, id) ON DELETE SET NULL (client_id),
    CONSTRAINT fk_mail_outbox_deal FOREIGN KEY (tenant_id, deal_id) REFERENCES deals (tenant_id, id) ON DELETE SET NULL (deal_id),
    CONSTRAINT chk_mail_outbox_source CHECK (source IN ('compose', 'reply', 'forward', 'proposal', 'store', 'mail_merge', 'document')),
    CONSTRAINT chk_mail_outbox_status CHECK (status IN ('checking', 'review', 'held', 'approved', 'sending', 'sent', 'failed', 'rejected', 'cancelled'))
);
CREATE INDEX idx_mail_outbox_creator ON mail_outbox (tenant_id, created_by, created_at DESC);
CREATE INDEX idx_mail_outbox_due ON mail_outbox (status, next_attempt_at) WHERE status IN ('approved', 'failed');
CREATE INDEX idx_mail_outbox_held ON mail_outbox USING gin (approver_ids) WHERE status = 'held';

CREATE TABLE mail_attachments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       UUID NOT NULL,
    message_id      UUID,
    outbox_id       UUID,
    file_name       VARCHAR(255) NOT NULL,
    mime_type       VARCHAR(150) NOT NULL DEFAULT 'application/octet-stream',
    size_bytes      INT NOT NULL,
    storage_key     VARCHAR(500) NOT NULL,
    created_at      TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    CONSTRAINT fk_mail_attachments_message FOREIGN KEY (tenant_id, message_id) REFERENCES mail_messages (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_mail_attachments_outbox FOREIGN KEY (tenant_id, outbox_id) REFERENCES mail_outbox (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT chk_mail_attachments_owner CHECK (message_id IS NOT NULL OR outbox_id IS NOT NULL)
);
CREATE INDEX idx_mail_attachments_message ON mail_attachments (message_id);
CREATE INDEX idx_mail_attachments_outbox ON mail_attachments (outbox_id);

ALTER TABLE tenant_settings ADD COLUMN mail_sync_days INT NOT NULL DEFAULT 90
    CONSTRAINT chk_tenant_settings_mail_sync_days CHECK (mail_sync_days BETWEEN 1 AND 3650);

-- Tenant isolation for staff (client contacts never see mail); the sync worker runs in the system scope.
DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['mail_domains', 'mailboxes', 'mail_folders', 'mail_rules', 'mail_threads', 'mail_messages', 'mail_outbox', 'mail_attachments'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY %I ON %I FOR ALL USING ((tenant_id = app_current_tenant() AND app_is_internal()) OR app_is_system()) WITH CHECK ((tenant_id = app_current_tenant() AND app_is_internal()) OR app_is_system())',
            t || '_tenant_policy', t);
    END LOOP;
    -- Mail linked to a client is part of that client's history: visible to whoever may see the client.
    FOREACH t IN ARRAY ARRAY['mail_threads', 'mail_messages', 'mail_outbox'] LOOP
        EXECUTE format(
            'CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))) WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])))',
            t || '_portfolio_policy', t);
    END LOOP;
END $$;

COMMIT;
