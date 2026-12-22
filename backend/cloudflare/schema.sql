-- Salinan schema D1 lengkap untuk dieksekusi langsung melalui Cloudflare D1 Console jika membuat database kosong baru.
-- Mencerminkan kondisi akhir setelah SELURUH migrasi diterapkan secara berurutan:
--   1. migrations/0001_init.sql
--   2. migrations/0002_auto_replacement.sql
--   3. migrations/0003_international_country_support.sql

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
  country_code TEXT NOT NULL DEFAULT '+62' CHECK (
    country_code GLOB '+[1-9]*'
    AND length(country_code) BETWEEN 2 AND 4
    AND substr(country_code, 2) NOT GLOB '*[^0-9]*'
  ),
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

CREATE INDEX IF NOT EXISTS idx_number_requests_user_country_created
  ON number_requests (user_id, country_code, created_at DESC);

-- Urutan kolom cocok 1:1 dengan hasil 0001_init.sql diikuti ALTER TABLE pada 0002_auto_replacement.sql.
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
  updated_at INTEGER NOT NULL,
  provider_reference_id TEXT,
  cost_model TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (cost_model IN ('FREE', 'PAID', 'UNKNOWN')),
  pstn_sms_capable INTEGER NOT NULL DEFAULT 0 CHECK (pstn_sms_capable IN (0, 1)),
  replacement_status TEXT CHECK (replacement_status IN (
    'REPLACEMENT_PENDING',
    'REPLACING',
    'REPLACED',
    'REPLACEMENT_FAILED'
  )),
  replacement_note TEXT,
  replaced_by_number_id TEXT,
  replaces_number_id TEXT,
  auto_replace_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_replace_enabled IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_virtual_numbers_user_created
  ON virtual_numbers (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_virtual_numbers_expiry
  ON virtual_numbers (status, expires_at);

CREATE TABLE IF NOT EXISTS number_replacement_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  old_number_id TEXT NOT NULL,
  new_number_id TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'REPLACEMENT_PENDING',
    'REPLACING',
    'REPLACED',
    'REPLACEMENT_FAILED'
  )),
  reason TEXT NOT NULL CHECK (reason IN (
    'EXPIRING_SOON',
    'EXPIRED',
    'MANUAL_TRIGGER'
  )),
  preferred_provider_key TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at INTEGER,
  lock_started_at INTEGER,
  last_error TEXT,
  status_note TEXT,
  old_number_released INTEGER NOT NULL DEFAULT 0 CHECK (old_number_released IN (0, 1)),
  notified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (old_number_id) REFERENCES virtual_numbers(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_replacement_active_user
  ON number_replacement_jobs (user_id)
  WHERE status IN ('REPLACEMENT_PENDING', 'REPLACING');

CREATE INDEX IF NOT EXISTS idx_replacement_jobs_user_created
  ON number_replacement_jobs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_replacement_jobs_due
  ON number_replacement_jobs (status, next_retry_at);

CREATE TABLE IF NOT EXISTS user_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'NUMBER_REPLACED',
    'REPLACEMENT_PENDING',
    'REPLACEMENT_FAILED'
  )),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  related_number_id TEXT,
  job_id TEXT,
  read INTEGER NOT NULL DEFAULT 0 CHECK (read IN (0, 1)),
  created_at INTEGER NOT NULL,
  read_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
  ON user_notifications (user_id, created_at DESC);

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
    'ADAPTER_CHECKED',
    'NUMBER_REPLACED',
    'REPLACEMENT_PENDING',
    'REPLACEMENT_FAILED'
  )),
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_privacy_logs_user_created
  ON privacy_audit_logs (user_id, created_at DESC);
