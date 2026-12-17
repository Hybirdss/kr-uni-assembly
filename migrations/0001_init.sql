CREATE TABLE signatures (
  email_hmac TEXT NOT NULL UNIQUE,
  email_domain TEXT NOT NULL,
  student_id_hmac TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('enrolled', 'alumni')),
  name_enc TEXT NOT NULL,
  student_id_enc TEXT NOT NULL,
  department_enc TEXT NOT NULL,
  consent_version TEXT NOT NULL,
  consent_collect_at INTEGER NOT NULL,
  consent_third_party_at INTEGER NOT NULL,
  signed_at INTEGER NOT NULL
) STRICT;

CREATE INDEX signatures_signed_at ON signatures(signed_at);

CREATE TABLE stats_counters (
  key TEXT PRIMARY KEY CHECK (key IN ('total', 'enrolled', 'alumni')),
  value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0)
) STRICT;

INSERT INTO stats_counters (key, value) VALUES ('total', 0), ('enrolled', 0), ('alumni', 0);

CREATE TRIGGER trg_signatures_after_insert AFTER INSERT ON signatures
BEGIN
  UPDATE stats_counters SET value = value + 1 WHERE key IN ('total', NEW.status);
END;

CREATE TRIGGER trg_signatures_after_delete AFTER DELETE ON signatures
BEGIN
  UPDATE stats_counters SET value = value - 1 WHERE key IN ('total', OLD.status);
END;

CREATE TABLE otp_challenges (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign', 'withdraw', 'purge')),
  email_hmac TEXT NOT NULL,
  otp_hmac TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE', 'CONSUMED', 'LOCKED', 'SEND_FAILED')),
  provider_msg_id TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX otp_email_purpose ON otp_challenges(email_hmac, purpose, created_at);
CREATE INDEX otp_expiry ON otp_challenges(expires_at);

CREATE TABLE rate_limits (
  key_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  hits INTEGER NOT NULL DEFAULT 0 CHECK (hits >= 0),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (key_hash, window_start)
) STRICT;

CREATE INDEX rate_expiry ON rate_limits(expires_at);

CREATE TABLE daily_quotas (
  day TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0)
) STRICT;

CREATE TABLE admin_sessions (
  id_hash TEXT PRIMARY KEY,
  ip_hmac TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
) STRICT;

CREATE INDEX session_expiry ON admin_sessions(expires_at);

CREATE TABLE admin_audit_logs (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('LOGIN', 'LOGOUT', 'EXPORT_CSV', 'PURGE_REQUEST', 'PURGE_ALL')),
  reason TEXT,
  row_count INTEGER CHECK (row_count >= 0),
  ip_hmac TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE security_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  ip_hmac TEXT,
  path TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX security_events_time ON security_events(created_at);
CREATE INDEX security_events_type_time ON security_events(event_type, created_at);
