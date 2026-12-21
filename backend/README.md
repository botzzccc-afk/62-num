# Backend & Panduan Deployment — Private Number +62

Direktori ini berisi **Firebase Cloud Functions v2 (TypeScript)** yang sudah diaudit dan siap di-deploy ke proyek Firebase yang digunakan aplikasi Android **Private Number +62**.

## Ringkasan Konfigurasi Proyek

| Parameter | Nilai |
| --- | --- |
| Firebase Project ID | `gen-lang-client-0300799252` (lihat `.firebaserc`) |
| Firestore Database ID | `ai-studio-android-privaten-75e26084-af96-439c-b98d-8c66a1729f1c` |
| Source Cloud Functions | `backend/functions` (terdaftar di `firebase.json`) |
| Codebase | `default` |
| Runtime Node.js | `nodejs22` (Node.js 20 sudah decommissioned 30 Oktober 2026) |
| Region Cloud Functions | `us-central1` (selaras dengan default `Firebase.functions` di Android) |
| Batas Instance | `maxInstances: 10` (kontrol biaya dasar) |
| Adapter Default | `none_configured` (mengembalikan `PROVIDER_NOT_CONFIGURED`) |

## Struktur Modul Backend

- `functions/package.json` — Dependency `firebase-admin` (`^13.0.0`), `firebase-functions` (`^6.0.0`), `typescript` (`^5.7.0`), `engines.node: "22"`.
- `functions/tsconfig.json` — Konfigurasi TypeScript ketat (`strict: true`, `target: "ES2022"`, `module: "commonjs"`, `outDir: "lib"`).
- `functions/.env.example` — Contoh parameter **non-rahasia** (`FIRESTORE_DATABASE_ID`, `PROVIDER_ADAPTER`). Jangan menaruh secret di sini.
- `functions/src/types.ts` — Kontrak tipe modular `firebase-admin/firestore`.
- `functions/src/validation.ts` — Validasi format **E.164 Indonesia** (`^\+62[1-9][0-9]{7,12}$`), batas payload & SMS (`body` 1–1600, `sender` 1–64, raw body maks. 16 KB), `Content-Type: application/json`, rate limit, stale lock `PROCESSING`, masa berlaku `expiresAt`, hashing SHA-256, ekstraksi OTP, dan perbandingan token timing-safe.
- `functions/src/adapters.ts` — Interface `NumberProviderAdapter`, `ProviderAdapterRegistry`, `UnconfiguredProviderAdapter`, dan kontrak `OfficialProviderContractAdapter` (tanpa endpoint fiktif).
- `functions/src/index.ts` — Endpoint `requestIndonesianNumber` (callable) dan `receiveProviderSmsWebhook` (HTTPS POST) pada region `us-central1`.
- `functions/tests/backend.logic.test.js` — Unit test Node untuk seluruh logika validasi, rate limit, stale lock, token webhook, OTP, dan adapter.

> **Catatan path:** Modul adapter berada di `backend/functions/src/adapters.ts` (bukan subfolder `adapters/index.ts`).

## Koleksi Firestore Khusus Backend (Client Deny-All)

| Koleksi | Fungsi | Akses Klien |
| --- | --- | --- |
| `/numberRegistry/{registryId}` | Pemetaan E.164 Indonesia → `ownerUid` & `virtualNumberId` | Ditolak seluruhnya |
| `/webhookEvents/{eventId}` | Ledger deduplikasi `providerMessageId` (tanpa isi SMS/OTP) | Ditolak seluruhnya |
| `/rateLimits/{limitId}` | Kuota rate limiting permintaan nomor per UID | Ditolak seluruhnya |

## Panduan Deployment yang Aman

Jalankan seluruh perintah berikut dari **root proyek** (folder yang berisi `firebase.json` dan `.firebaserc`).

### 1. Prasyarat Proyek Firebase & Google Cloud

1. Pastikan proyek `gen-lang-client-0300799252` sudah berada pada **Blaze Plan** (pay-as-you-go), karena Cloud Functions v2, Cloud Build, Artifact Registry, dan Secret Manager mewajibkan billing aktif.
2. Pasang Firebase CLI terbaru (minimal v13+ yang mendukung `nodejs22` dan `defineSecret`):
   ```bash
   npm install -g firebase-tools
   firebase --version
   ```
3. Login dan pastikan target proyek aktif adalah `gen-lang-client-0300799252`:
   ```bash
   firebase login
   firebase use gen-lang-client-0300799252
   ```
4. Aktifkan API Google Cloud yang diperlukan (jika belum aktif di Console):
   - Cloud Functions API (`cloudfunctions.googleapis.com`)
   - Cloud Build API (`cloudbuild.googleapis.com`)
   - Artifact Registry API (`artifactregistry.googleapis.com`)
   - Secret Manager API (`secretmanager.googleapis.com`)
   - Cloud Run Admin API (`run.googleapis.com`)
   - Eventarc API (`eventarc.googleapis.com`)

### 2. Siapkan Secret di Firebase Secret Manager

Seluruh API key/token **wajib** disimpan di Secret Manager (`defineSecret`), tidak pernah di APK Android, kode sumber, `.env`, atau Firestore.

Karena kedua fungsi mengikat secret via `defineSecret`, ketiga secret ini **harus memiliki versi di Secret Manager sebelum `firebase deploy --only functions`**:

```bash
# Kredensial penyedia nomor resmi (isi nilai asli saat penyedia resmi sudah tersedia)
firebase functions:secrets:set PROVIDER_API_KEY --project gen-lang-client-0300799252
firebase functions:secrets:set PROVIDER_API_SECRET --project gen-lang-client-0300799252

# Token autentikasi webhook SMS masuk (buat nilai acak kuat, minimal 32 byte hex)
# Contoh membuat token acak di terminal: openssl rand -hex 32
firebase functions:secrets:set PROVIDER_WEBHOOK_TOKEN --project gen-lang-client-0300799252
```

> **Catatan keamanan:** Selama belum ada penyedia resmi, Anda dapat mengisi `PROVIDER_API_KEY` dan `PROVIDER_API_SECRET` sementara dengan nilai non-aktif yang tidak sensitif (mis. `UNCONFIGURED`) hanya agar Secret Manager memiliki versi awal saat deploy—adapter `none_configured` tetap menolak alokasi dan mengembalikan `PROVIDER_NOT_CONFIGURED`. Untuk `PROVIDER_WEBHOOK_TOKEN`, selalu gunakan token acak kuat (`openssl rand -hex 32`). Jangan pernah membagikan nilai token tersebut ke klien Android atau commit ke Git.

### 3. Parameter Non-Rahasia (Opsional)

Default di `backend/functions/src/index.ts` sudah benar:
- `FIRESTORE_DATABASE_ID` = `ai-studio-android-privaten-75e26084-af96-439c-b98d-8c66a1729f1c`
- `PROVIDER_ADAPTER` = `none_configured`

Jika ingin mengaturnya secara eksplisit saat deploy, salin `backend/functions/.env.example` ke `backend/functions/.env.gen-lang-client-0300799252` (file `.env` sudah masuk `.gitignore`). Jangan pernah memasukkan secret ke file `.env`.

### 4. Instalasi, Build TypeScript, dan Uji Lokal

```bash
npm --prefix backend/functions install
npm --prefix backend/functions test
```

Perintah `npm --prefix backend/functions test` otomatis menjalankan kompilasi TypeScript (`tsc`) diikuti seluruh pengujian unit (`node --test tests/*.test.js`).

### 5. Deploy Cloud Functions & Firestore Rules

`firebase.json` sudah mengonfigurasi `predeploy` untuk menjalankan `npm --prefix "$RESOURCE_DIR" run build` secara otomatis sebelum unggah.

```bash
# Deploy hanya Cloud Functions
firebase deploy --only functions --project gen-lang-client-0300799252

# (Opsional jika aturan berubah) Deploy Firestore Security Rules
firebase deploy --only firestore:rules --project gen-lang-client-0300799252
```

Untuk memverifikasi daftar fungsi dan runtime yang ter-deploy:

```bash
firebase functions:list --project gen-lang-client-0300799252
```

Pastikan muncul:
- `requestIndonesianNumber` (`us-central1`, `v2`, `callable`, `nodejs22`)
- `receiveProviderSmsWebhook` (`us-central1`, `v2`, `https`, `nodejs22`)

### 6. Verifikasi Pasca-Deploy

1. **Uji `receiveProviderSmsWebhook` tanpa token (wajib HTTP `401`):**
   ```bash
   curl -i -X POST \
     -H "Content-Type: application/json" \
     -d '{}' \
     "https://us-central1-gen-lang-client-0300799252.cloudfunctions.net/receiveProviderSmsWebhook"
   ```
   Respons yang diharapkan: `HTTP/2 401` dengan `{"error":"Unauthorized webhook signature"}`.
2. **Uji dari aplikasi Android:** Login dengan akun Google → tekan tombol permintaan nomor di Dashboard → status yang diterima harus `PROVIDER_NOT_CONFIGURED` (tidak ada nomor simulasi/palsu).
3. **Pantau log aman (tanpa secret, nomor E.164, isi SMS, atau OTP):**
   ```bash
   firebase functions:log --only requestIndonesianNumber,receiveProviderSmsWebhook --project gen-lang-client-0300799252
   ```

## Daftar Konfigurasi yang Masih Dibutuhkan di Luar Repositori

1. **Aktivasi Blaze Plan** dan API Google Cloud terkait pada proyek `gen-lang-client-0300799252`.
2. **Pembuatan 3 secret** di Firebase Secret Manager (`PROVIDER_API_KEY`, `PROVIDER_API_SECRET`, `PROVIDER_WEBHOOK_TOKEN`).
3. **Implementasi adapter penyedia resmi** pada `backend/functions/src/adapters.ts`:
   - Memilih penyedia nomor virtual Indonesia (`+62`) resmi dan berizin yang mendukung nomor eksklusif dan SMS masuk.
   - Menghubungkan SDK/API resmi penyedia ke implementasi baru `NumberProviderAdapter` (tanpa mengarang endpoint).
   - Menetapkan `whatsappOfficialProofAvailable: true` **hanya** jika terdapat bukti resmi tertulis dari penyedia.
   - Mengubah `PROVIDER_ADAPTER` ke key adapter resmi setelah implementasi dan kredensial tervalidasi.
4. **Konfigurasi webhook di dashboard penyedia resmi** menuju URL `https://us-central1-gen-lang-client-0300799252.cloudfunctions.net/receiveProviderSmsWebhook` dengan header `x-provider-token` yang nilainya sama persis dengan `PROVIDER_WEBHOOK_TOKEN`.
5. **Catatan dependensi (`npm audit`):** Hasil pemeriksaan dependency produksi sebelumnya mencatat 0 celah kritis/tinggi dan 9 temuan moderat transitif (`uuid < 11.1.1`) dari rantai `firebase-admin@13` / `firebase-functions@6`. Upgrade ke major version berikutnya dapat dijadwalkan terpisah setelah uji regresi penuh.

## Menjalankan Rollback / Rotasi Secret

- Rotasi webhook token:
  ```bash
  firebase functions:secrets:set PROVIDER_WEBHOOK_TOKEN --project gen-lang-client-0300799252
  firebase deploy --only functions:receiveProviderSmsWebhook --project gen-lang-client-0300799252
  ```
- Jika perlu memutus sementara layanan permintaan nomor, kembalikan `PROVIDER_ADAPTER` ke `none_configured` lalu redeploy `requestIndonesianNumber`.
