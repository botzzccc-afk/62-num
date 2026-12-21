-- Private Number +62 — Cloudflare D1 Initial Migration (0001_init.sql)
-- Seluruh data pengguna terisolasi berdasarkan user_id yang diekstrak dari Firebase ID Token terverifikasi.

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  photo_url TEXT,
  mask_otp_by_default INTEGER NOT NULL DEFAULT 1 CHECK (mask_otp_by_default IN (0, 1)),
  mask_numbers_on_dashboard INTEGER NOT NULL DEFAULT 0 CHECK (mask_numbers_on_dashboard IN (0, 1)),
  hide_message_preview INTEGER NOT NULL DEFAULT 1 CHECK (hide_message_preview IN (0, 1)),
  auto_delete_days INTEGER NOT NULL DEFAULT 30 CHECK (auto_delete_days IN (0, 7, 30, 90)),
  otp_highlight_enabled INTEGER NOT NULL DEFAULT 1 CHECK (otp_highlight_enabled IN (0, 1)),
  privacy_audit_enabled INTEGER NOT NULL DEFAULT 1 CHECK (privacy_audit_enabled IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS number_requests (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  country_code TEXT NOT NULL DEFAULT '+62' CHECK (country_code = '+62'),
  preferred_type TEXT NOT NULL CHECK (preferred_type IN ('PERMANENT_FREE', 'EXCLUSIVE_DEDICATED')),
  purpose TEXT NOT NULL,
  provider_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'PENDING_PROVIDER',
    'PROCESSING',
    'PROVIDER_NOT_CONFIGURED',
    'UNAVAILABLE',
    'CANCELLED',
    'FULFILLED'
  )),
  status_note TEXT,
  allocated_number_id TEXT,
  processing_started_at_ms INTEGER,
  processing_attempt INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_number_requests_user_created
  ON number_requests (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS virtual_numbers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  e164_number TEXT NOT NULL UNIQUE,
  provider_key TEXT NOT NULL,
  provider_name TEXT NOT NULL,
  number_type TEXT NOT NULL CHECK (number_type IN ('TEMPORARY', 'DEDICATED_RENTED', 'UNSUPPORTED')),
  status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'INACTIVE', 'EXPIRED')),
  exclusive INTEGER NOT NULL DEFAULT 0 CHECK (exclusive IN (0, 1)),
  inbound_sms_supported INTEGER NOT NULL DEFAULT 0 CHECK (inbound_sms_supported IN (0, 1)),
  whatsapp_eligible INTEGER NOT NULL DEFAULT 0 CHECK (whatsapp_eligible IN (0, 1)),
  whatsapp_support_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK (whatsapp_support_status IN (
    'UNVERIFIED',
    'NOT_SUPPORTED',
    'OFFICIAL_VERIFIED'
  )),
  whatsapp_evidence_reference TEXT,
  label TEXT NOT NULL DEFAULT 'Nomor Privat +62',
  expires_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_virtual_numbers_user_created
  ON virtual_numbers (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS sms_messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  virtual_number_id TEXT NOT NULL,
  recipient_number TEXT NOT NULL,
  sender TEXT NOT NULL,
  body TEXT NOT NULL,
  detected_otp TEXT,
  has_otp INTEGER NOT NULL DEFAULT 0 CHECK (has_otp IN (0, 1)),
  read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  provider_message_id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (virtual_number_id) REFERENCES virtual_numbers(id)
);

CREATE INDEX IF NOT EXISTS idx_sms_messages_user_received
  ON sms_messages (user_id, received_at DESC);

-- Ledger deduplikasi webhook global (TIDAK menyimpan isi SMS maupun OTP).
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  provider_key TEXT NOT NULL,
  provider_message_id TEXT NOT NULL,
  message_doc_id TEXT NOT NULL,
  processed_at INTEGER NOT NULL,
  UNIQUE (provider_key, provider_message_id)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  user_id TEXT PRIMARY KEY,
  window_start_ms INTEGER NOT NULL,
  last_request_ms INTEGER NOT NULL,
  count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS privacy_audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'LOGIN',
    'PRIVACY_UPDATED',
    'NUMBER_REQUESTED',
    'REQUEST_CANCELLED',
    'HISTORY_CLEARED',
    'SMS_DELETED',
    'ADAPTER_CHECKED'
  )),
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_privacy_logs_user_created
  ON privacy_audit_logs (user_id, created_at DESC);
