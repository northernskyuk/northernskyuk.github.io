CREATE TABLE cabinet_sessions (
    credential_hash TEXT PRIMARY KEY NOT NULL,
    pairing_id TEXT NOT NULL UNIQUE,
    encrypted_refresh_token TEXT NOT NULL,
    refresh_lock TEXT,
    refresh_lock_until INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER consume_pairing_after_claim
AFTER INSERT ON cabinet_sessions
BEGIN
    DELETE FROM pairings WHERE id = NEW.pairing_id;
END;

CREATE INDEX pairings_expiry ON pairings (expires_at);
