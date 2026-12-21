-- Mail in your own mailbox (and mail you sent or must approve) stays visible to you, even when it is linked to a
-- client outside your portfolio; colleagues still only see client-linked mail for clients in their portfolio.
BEGIN;

DROP POLICY mail_messages_portfolio_policy ON mail_messages;
CREATE POLICY mail_messages_portfolio_policy ON mail_messages AS RESTRICTIVE FOR ALL
    USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR mailbox_id IN (SELECT b.id FROM mailboxes b WHERE b.owner_id = app_current_user()))
    WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR mailbox_id IN (SELECT b.id FROM mailboxes b WHERE b.owner_id = app_current_user()));

DROP POLICY mail_threads_portfolio_policy ON mail_threads;
CREATE POLICY mail_threads_portfolio_policy ON mail_threads AS RESTRICTIVE FOR ALL
    USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR EXISTS (SELECT 1 FROM mail_messages mm JOIN mailboxes b ON b.id = mm.mailbox_id
                       WHERE mm.thread_id = mail_threads.id AND b.owner_id = app_current_user()))
    WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR EXISTS (SELECT 1 FROM mail_messages mm JOIN mailboxes b ON b.id = mm.mailbox_id
                       WHERE mm.thread_id = mail_threads.id AND b.owner_id = app_current_user()));

DROP POLICY mail_outbox_portfolio_policy ON mail_outbox;
CREATE POLICY mail_outbox_portfolio_policy ON mail_outbox AS RESTRICTIVE FOR ALL
    USING (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR created_by = app_current_user() OR app_current_user() = ANY (approver_ids))
    WITH CHECK (client_id IS NULL OR NOT (client_id = ANY ((SELECT app_portfolio_hidden_clients())::uuid[]))
           OR created_by = app_current_user() OR app_current_user() = ANY (approver_ids));

COMMIT;
