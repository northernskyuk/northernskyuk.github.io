ALTER TABLE pairings ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'authorizing', 'exchanging', 'ready', 'failed'));
ALTER TABLE pairings ADD COLUMN oauth_state_hash TEXT;
ALTER TABLE pairings ADD COLUMN pkce_verifier TEXT;
ALTER TABLE pairings ADD COLUMN encrypted_refresh_token TEXT;
ALTER TABLE pairings ADD COLUMN confirmation_code TEXT;

CREATE UNIQUE INDEX pairings_oauth_state_hash ON pairings (oauth_state_hash)
    WHERE oauth_state_hash IS NOT NULL;
