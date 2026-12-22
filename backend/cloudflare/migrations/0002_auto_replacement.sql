-- Private Number +62 — Auto Number Replacement & Multi-Provider Migration (0002_auto_replacement.sql)
-- Aman dijalankan di atas 0001_init.sql tanpa menghapus histori nomor maupun pesan SMS lama.

-- 1. Tambah metadata lifecycle, biaya, kapabilitas SMS eksternal, dan relasi penggantian pada virtual_numbers.
ALTER TABLE virtual_numbers ADD COLUMN provider_reference_id TEXT;
ALTER TABLE virtual_numbers ADD COLUMN cost_model TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (cost_model IN ('FREE', 'PAID', 'UNKNOWN'));
ALTER TABLE virtual_numbers ADD COLUMN pstn_sms_capable INTEGER NOT NULL DEFAULT 0 CHECK (pstn_sms_capable IN (0, 1));
ALTER TABLE virtual_numbers ADD COLUMN replacement_status TEXT CHECK (replacement_status IN (
  'REPLACEMENT_PENDING',
  'REPLACING',
  'REPLACED',
  'REPLACEMENT_FAILED'
));
ALTER TABLE virtual_numbers ADD COLUMN replacement_note TEXT;
ALTER TABLE virtual_numbers ADD COLUMN replaced_by_number_id TEXT;
ALTER TABLE virtual_numbers ADD COLUMN replaces_number_id TEXT;
ALTER TABLE virtual_numbers ADD COLUMN auto_replace_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_replace_enabled IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_virtual_numbers_expiry
  ON virtual_numbers (status, expires_at);

-- 2. Tabel pekerjaan pergantian nomor otomatis.
-- Partial unique index menjamin maksimal SATU proses pergantian aktif per pengguna pada satu waktu.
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

-- 3. Tabel notifikasi pengguna (pergantian nomor berhasil / tertunda / gagal).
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

-- 4. Perluas CHECK constraint event_type pada privacy_audit_logs tanpa kehilangan log lama.
CREATE TABLE IF NOT EXISTS privacy_audit_logs_new (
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

INSERT OR IGNORE INTO privacy_audit_logs_new (id, user_id, event_type, summary, created_at)
  SELECT id, user_id, event_type, summary, created_at FROM privacy_audit_logs;

DROP TABLE privacy_audit_logs;
ALTER TABLE privacy_audit_logs_new RENAME TO privacy_audit_logs;

CREATE INDEX IF NOT EXISTS idx_privacy_logs_user_created
  ON privacy_audit_logs (user_id, created_at DESC);
