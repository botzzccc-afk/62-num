# Backend Cloudflare Workers + D1 — Private Number +62

Backend ini menggantikan Firebase Cloud Functions sehingga proyek Firebase dapat **tetap berada di paket Spark (gratis)** hanya untuk **Firebase Authentication**. Penyimpanan data (permintaan nomor, nomor virtual, SMS/OTP, rate limit, audit log) dan verifikasi token dijalankan di **Cloudflare Workers Free + Cloudflare D1**.

> **Catatan migrasi:** Backend lama di `backend/functions/` dan aturan `firestore.rules` **sengaja tidak dihapus** sampai Anda selesai menguji deployment Cloudflare Workers secara live.

## Struktur File

```text
backend/cloudflare/
├── wrangler.jsonc              # Konfigurasi Workers Free, binding D1, dan vars non-rahasia
├── package.json                # Script typecheck, build, test, dan migrasi D1
├── tsconfig.json               # TypeScript strict (Cloudflare Workers types)
├── tsconfig.test.json          # Kompilasi CommonJS khusus uji Node 22
├── .dev.vars.example           # Contoh secret lokal Wrangler (tanpa nilai rahasia)
├── migrations/
│   └── 0001_init.sql           # Migration schema D1 otoritatif
├── schema.sql                  # Salinan SQL lengkap untuk tempel langsung di D1 Console
├── src/
│   ├── types.ts                # Tipe Env, D1 row, adapter, dan payload tervalidasi
│   ├── validation.ts           # Validasi E.164 +62, payload bounds, SHA-256, OTP, rate limit
│   ├── firebaseAuth.ts         # Verifikasi kriptografis Firebase ID Token (RS256 via Web Crypto)
│   ├── adapters.ts             # Kontrak adapter modular (PROVIDER_NOT_CONFIGURED)
│   ├── db.ts                   # Query D1 berparameter terisolasi per user_id
│   └── index.ts                # Router HTTPS Worker & seluruh endpoint API
└── tests/
    └── worker.test.cjs         # Uji Node 22 + node:sqlite nyata + RSA-2048 JWT
```

## Konfigurasi Cloudflare D1

- **Binding name:** `DB`
- **Database name:** `private-number-62-db`
- **Tabel:**
  - `user_profiles` — profil & preferensi privasi per `user_id`
  - `number_requests` — riwayat & kunci idempotensi `(user_id, id)`
  - `virtual_numbers` — kepemilikan eksklusif (`e164_number TEXT NOT NULL UNIQUE`)
  - `sms_messages` — SMS masuk & OTP terisolasi per `user_id`
  - `webhook_events` — ledger deduplikasi `UNIQUE(provider_key, provider_message_id)` (tanpa isi SMS/OTP)
  - `rate_limits` — jeda 15 detik & kuota 5 permintaan/jam per `user_id`
  - `privacy_audit_logs` — log aktivitas akun per `user_id`

## Daftar Endpoint Worker

| Method | Path | Autentikasi | Fungsi |
| --- | --- | --- | --- |
| `GET` | `/health` | Publik | Cek status layanan & `providerStatus` |
| `GET` | `/api/providers` | Publik | Daftar kapabilitas adapter (`PROVIDER_NOT_CONFIGURED`) |
| `POST` | `/requestIndonesianNumber` | `Authorization: Bearer <Firebase ID Token>` | Permintaan nomor `+62` idempotent, rate-limited, recovery & retry aman |
| `POST` | `/receiveProviderSmsWebhook` | Header `x-provider-token` | Webhook SMS resmi (abaikan `userId` payload, cek kepemilikan D1 & cegah duplikat) |
| `GET` | `/api/bootstrap` | `Authorization: Bearer <Firebase ID Token>` | Ambil profil, nomor, permintaan, SMS, & audit log milik UID |
| `GET` / `POST` | `/api/me` | `Authorization: Bearer <Firebase ID Token>` | Inisialisasi / baca profil akun |
| `PUT` | `/api/me/privacy` | `Authorization: Bearer <Firebase ID Token>` | Simpan preferensi privasi & retensi (`0/7/30/90` hari) |
| `GET` | `/api/numbers` | `Authorization: Bearer <Firebase ID Token>` | Daftar nomor virtual milik UID |
| `GET` | `/api/requests` | `Authorization: Bearer <Firebase ID Token>` | Daftar permintaan nomor milik UID |
| `POST` | `/api/requests/:requestId/cancel` | `Authorization: Bearer <Firebase ID Token>` | Batalkan permintaan `PENDING_PROVIDER` milik UID |
| `GET` | `/api/messages` | `Authorization: Bearer <Firebase ID Token>` | Daftar SMS milik UID |
| `PATCH` | `/api/messages/:messageId/flags` | `Authorization: Bearer <Firebase ID Token>` | Ubah `read`, `archived`, `pinned` milik UID |
| `DELETE` | `/api/messages/archived` | `Authorization: Bearer <Firebase ID Token>` | Hapus SMS arsip milik UID |
| `DELETE` | `/api/messages/:messageId` | `Authorization: Bearer <Firebase ID Token>` | Hapus 1 SMS milik UID |
| `GET` / `POST` / `DELETE` | `/api/privacy-logs` | `Authorization: Bearer <Firebase ID Token>` | Baca, tambah event `LOGIN`/`ADAPTER_CHECKED`, atau bersihkan log UID |

## Jaminan Keamanan & Batasan Gratis

- **Firebase Spark tetap gratis**: Login menggunakan Firebase Authentication. Tidak memakai Firebase Admin SDK, service account key, maupun Cloud Functions.
- **Verifikasi JWT kriptografis**: Worker memverifikasi tanda tangan **RS256** menggunakan JWKS resmi Google (`securetoken@system.gserviceaccount.com`) dengan validasi `iss`, `aud = gen-lang-client-0300799252`, `exp`, `iat`, `auth_time`, dan `sub`. UID diambil **hanya** dari token terverifikasi.
- **Anti-duplikat & anti-spoofing**: Nomor E.164 unik secara global di D1; webhook palsu/tanpa token ditolak (`401`), duplikat mengembalikan `200 { duplicate: true }` tanpa menulis baris kedua.
- **Tidak ada nomor/SMS/OTP palsu**: Default `PROVIDER_ADAPTER = none_configured` mengembalikan `PROVIDER_NOT_CONFIGURED`.
- **Hemat kuota Cloudflare Free**: Android melakukan 1 panggilan `GET /api/bootstrap` terkoalesi untuk 5 stream UI dengan polling ringan tiap 20 detik.

## Langkah Deployment melalui Dashboard Cloudflare (Paket Free)

> Jangan mengaktifkan paket Workers Paid — seluruh fitur yang digunakan di sini berjalan di **Cloudflare Workers Free + D1 Free**.

### 1. Buat Database D1

1. Buka **Cloudflare Dashboard** → menu **Storage & Databases** → **D1 SQL Database**.
2. Klik **Create** → beri nama `private-number-62-db` → pilih lokasi terdekat (mis. Asia-Pacific / Singapore) → klik **Create**.
3. Catat **Database ID** (UUID) yang muncul, lalu buka tab **Console**.
4. Salin seluruh isi file `backend/cloudflare/schema.sql`, tempel ke Console D1, lalu klik **Execute**.
5. Pastikan ke-7 tabel (`user_profiles`, `number_requests`, `virtual_numbers`, `sms_messages`, `webhook_events`, `rate_limits`, `privacy_audit_logs`) sudah tampil di tab **Tables**.

### 2. Buat & Deploy Worker

Anda dapat men-deploy melalui **GitHub integration** di Dashboard Cloudflare (rekomendasi, tanpa CLI) atau **Wrangler CLI**:

- **Melalui Dashboard Cloudflare (Workers & Pages):**
  1. Buka **Workers & Pages** → **Create** → pilih tab **Workers** → hubungkan repositori GitHub proyek ini.
  2. Atur **Root directory**: `backend/cloudflare`.
  3. Update `database_id` di `backend/cloudflare/wrangler.jsonc` dengan UUID D1 dari Langkah 1 (ganti `REPLACE_WITH_D1_DATABASE_ID`).
  4. Pastikan **Build command** tidak mengubah `src/index.ts`, dan **Deploy command** memakai `npx wrangler deploy`.
  5. Pastikan paket akun tetap **Workers Free**.

- **Alternatif melalui Wrangler CLI (lokal):**
  ```bash
  cd backend/cloudflare
  npx wrangler login
  # Pastikan database_id di wrangler.jsonc sudah diganti UUID D1 asli
  npx wrangler d1 migrations apply private-number-62-db --remote
  npx wrangler deploy
  ```

### 3. Bind D1 & Atur Secret di Dashboard Cloudflare

1. Buka Worker **`private-number-62-worker`** → **Settings** → **Bindings**.
2. Pastikan ada binding **D1 Database**:
   - **Variable name:** `DB`
   - **Database:** `private-number-62-db`
3. Buka **Settings** → **Variables and Secrets**.
4. Pastikan variabel **Plaintext / Text** berikut ada:
   - `FIREBASE_PROJECT_ID` = `gen-lang-client-0300799252`
   - `PROVIDER_ADAPTER` = `none_configured`
   - `ALLOWED_ORIGINS` = *(kosong untuk aplikasi Android native)*
5. Tambahkan **Encrypted Secret** (tipe **Secret**, bukan Text):
   - `PROVIDER_WEBHOOK_TOKEN` = string acak kuat (contoh hasil `openssl rand -hex 32`)
   - `PROVIDER_API_KEY` = isi hanya saat penyedia resmi sudah tersedia
   - `PROVIDER_API_SECRET` = isi hanya saat penyedia resmi sudah tersedia
6. Klik **Deploy / Save** agar binding & secret aktif.

### 4. Sambungkan Aplikasi Android ke Worker

1. Salin URL HTTPS Worker Anda dari Dashboard Cloudflare, contoh:
   `https://private-number-62-worker.<subdomain-anda>.workers.dev`
2. Di **AI Studio → Secrets** (atau file `.env` lokal sebelum build APK), atur:
   ```env
   WORKER_BASE_URL=https://private-number-62-worker.<subdomain-anda>.workers.dev
   ```
3. Jalankan ulang build/preview Android. Aplikasi otomatis mewajibkan `https://` dan menolak placeholder `REPLACE_WITH`.

### 5. Verifikasi Pasca-Deploy

1. Cek endpoint kesehatan (harus HTTP `200`):
   ```bash
   curl -i "https://private-number-62-worker.<subdomain-anda>.workers.dev/health"
   ```
2. Cek penolakan webhook palsu (harus HTTP `401`):
   ```bash
   curl -i -X POST \
     -H "Content-Type: application/json" \
     -H "x-provider-token: token_salah" \
     -d '{}' \
     "https://private-number-62-worker.<subdomain-anda>.workers.dev/receiveProviderSmsWebhook"
   ```
3. Cek endpoint terproteksi tanpa token (harus HTTP `401`):
   ```bash
   curl -i "https://private-number-62-worker.<subdomain-anda>.workers.dev/api/bootstrap"
   ```
4. Login Google di aplikasi Android → tekan **Ajukan Nomor +62** → pastikan status yang kembali adalah `PROVIDER_NOT_CONFIGURED` tanpa nomor simulasi.

### 6. Menghapus Backend Lama (Hanya Setelah Live Test Berhasil)

Setelah seluruh pengujian live di atas berhasil, barulah Anda dapat mempertimbangkan mengarsipkan/menghapus `backend/functions/` dan bagian `functions` di `firebase.json` agar proyek benar-benar bebas dari ketergantungan Cloud Functions.
