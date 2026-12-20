-- Key accounts: high-severity issues on a key account escalate above the account manager.
ALTER TABLE clients ADD COLUMN is_key_account BOOLEAN NOT NULL DEFAULT false;
