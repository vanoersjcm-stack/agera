-- Mailboxes are set up by HQ: personal mailboxes for one person, shared mailboxes (finance@, info@) for several.
BEGIN;

ALTER TABLE mailboxes ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'personal';
ALTER TABLE mailboxes ALTER COLUMN owner_id DROP NOT NULL;
ALTER TABLE mailboxes ADD CONSTRAINT chk_mailboxes_kind
    CHECK ((kind = 'personal' AND owner_id IS NOT NULL) OR (kind = 'shared' AND owner_id IS NULL));

CREATE TABLE mailbox_members (
    tenant_id   UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    mailbox_id  UUID NOT NULL,
    user_id     UUID NOT NULL,
    created_at  TIMESTAMPTZ(3) NOT NULL DEFAULT NOW(),
    PRIMARY KEY (mailbox_id, user_id),
    CONSTRAINT fk_mailbox_members_mailbox FOREIGN KEY (tenant_id, mailbox_id) REFERENCES mailboxes (tenant_id, id) ON DELETE CASCADE,
    CONSTRAINT fk_mailbox_members_user FOREIGN KEY (tenant_id, user_id) REFERENCES users (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_mailbox_members_user ON mailbox_members (user_id);

ALTER TABLE mailbox_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY mailbox_members_tenant_policy ON mailbox_members FOR ALL
    USING ((tenant_id = app_current_tenant() AND app_is_internal()) OR app_is_system())
    WITH CHECK ((tenant_id = app_current_tenant() AND app_is_internal()) OR app_is_system());

-- Mailboxes the current person may use: their own, and shared ones they are a member of.
CREATE OR REPLACE FUNCTION app_usable_mailboxes() RETURNS uuid[]
    LANGUAGE sql STABLE AS $$
    SELECT COALESCE(array_agg(id), '{}') FROM (
        SELECT b.id FROM mailboxes b WHERE b.owner_id = app_current_user()
        UNION SELECT mm.mailbox_id FROM mailbox_members mm WHERE mm.user_id = app_current_user()
    ) x
$$;

DROP POLICY mail_messages_portfolio_policy ON mail_messages;
CREATE POLICY mail_messages_portfolio_policy ON mail_messages AS RESTRICTIVE FOR ALL
    USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])) OR mailbox_id = ANY ((SELECT app_usable_mailboxes())::uuid[]))
    WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[])) OR mailbox_id = ANY ((SELECT app_usable_mailboxes())::uuid[]));

DROP POLICY mail_threads_portfolio_policy ON mail_threads;
CREATE POLICY mail_threads_portfolio_policy ON mail_threads AS RESTRICTIVE FOR ALL
    USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR EXISTS (SELECT 1 FROM mail_messages mm WHERE mm.thread_id = mail_threads.id AND mm.mailbox_id = ANY ((SELECT app_usable_mailboxes())::uuid[])))
    WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR EXISTS (SELECT 1 FROM mail_messages mm WHERE mm.thread_id = mail_threads.id AND mm.mailbox_id = ANY ((SELECT app_usable_mailboxes())::uuid[])));

COMMIT;
