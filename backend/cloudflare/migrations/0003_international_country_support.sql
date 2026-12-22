-- Private Number +62 — International Country Code Support Migration (0003_international_country_support.sql)
-- Aman dijalankan di atas 0001_init.sql + 0002_auto_replacement.sql tanpa menghapus data lama.
--
-- Catatan transaksi Cloudflare D1:
-- - Jangan menyertakan BEGIN/COMMIT eksplisit di file migrasi D1; Wrangler/D1 menjalankan
--   setiap file migrasi secara atomik dalam transaksi terkelola.
-- - Tidak ada tabel yang memiliki FOREIGN KEY merujuk ke number_requests maupun privacy_audit_logs.
-- - Rebuild memakai INSERT INTO (TANPA OR IGNORE) sehingga migrasi gagal dengan aman bila ada
--   baris yang tidak valid, tanpa menghilangkan histori secara diam-diam.

-- 1. Rebuild aman tabel number_requests untuk menghapus batasan CHECK (country_code = '+62')
--    dan mengizinkan kode negara internasional ITU-T E.164 (+1 s/d +999, default '+62').
CREATE TABLE number_requests_new (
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

INSERT INTO number_requests_new (
  id,
  user_id,
  country_code,
  preferred_type,
  purpose,
  provider_key,
  status,
  status_note,
  allocated_number_id,
  processing_started_at_ms,
  processing_attempt,
  last_error,
  created_at,
  updated_at
)
SELECT
  id,
  user_id,
  country_code,
  preferred_type,
  purpose,
  provider_key,
  status,
  status_note,
  allocated_number_id,
  processing_started_at_ms,
  processing_attempt,
  last_error,
  created_at,
  updated_at
FROM number_requests;

DROP TABLE number_requests;
ALTER TABLE number_requests_new RENAME TO number_requests;

-- Pertahankan index lama dan tambahkan index pendukung pencarian kode negara.
CREATE INDEX IF NOT EXISTS idx_number_requests_user_created
  ON number_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_number_requests_user_country_created
  ON number_requests (user_id, country_code, created_at DESC);

-- 2. Jaminan idempoten seluruh index penting pasca-0001 dan 0002 (tidak menghapus histori audit/SMS).
CREATE INDEX IF NOT EXISTS idx_virtual_numbers_user_created
  ON virtual_numbers (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_virtual_numbers_expiry
  ON virtual_numbers (status, expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_replacement_active_user
  ON number_replacement_jobs (user_id)
  WHERE status IN ('REPLACEMENT_PENDING', 'REPLACING');

CREATE INDEX IF NOT EXISTS idx_replacement_jobs_user_created
  ON number_replacement_jobs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_replacement_jobs_due
  ON number_replacement_jobs (status, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
  ON user_notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sms_messages_user_received
  ON sms_messages (user_id, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_privacy_logs_user_created
  ON privacy_audit_logs (user_id, created_at DESC);
