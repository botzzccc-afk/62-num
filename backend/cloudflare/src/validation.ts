import type {
  PreferredNumberType,
  PrivacyEventType,
  ValidatedNumberRequestInput,
  ValidatedPrivacySettingsInput,
  ValidatedSmsWebhookPayload,
} from "./types";

export const LIMITS = {
  REQUEST_ID_MIN: 1,
  REQUEST_ID_MAX: 128,
  PURPOSE_MIN: 3,
  PURPOSE_MAX: 120,
  PROVIDER_KEY_MIN: 3,
  PROVIDER_KEY_MAX: 60,
  PROVIDER_MSG_ID_MIN: 1,
  PROVIDER_MSG_ID_MAX: 128,
  PROVIDER_REF_ID_MAX: 128,
  SENDER_MIN: 1,
  SENDER_MAX: 64,
  SMS_BODY_MIN: 1,
  SMS_BODY_MAX: 1600,
  LABEL_MAX: 80,
  STATUS_NOTE_MAX: 240,
  DISPLAY_NAME_MAX: 100,
  EMAIL_MAX: 150,
  PHOTO_URL_MAX: 500,
  AUDIT_SUMMARY_MAX: 160,
  WEBHOOK_MAX_RAW_BYTES: 16 * 1024,
  API_MAX_RAW_BYTES: 8 * 1024,
  HEADER_TOKEN_MAX: 512,
  RATE_LIMIT_MAX_PER_WINDOW: 5,
  RATE_LIMIT_WINDOW_MS: 60 * 60 * 1000,
  RATE_LIMIT_COOLDOWN_MS: 15 * 1000,
  PROCESSING_STALE_MS: 2 * 60 * 1000,
  MAX_PROCESSING_ATTEMPTS: 3,
  REPLACEMENT_STALE_MS: 3 * 60 * 1000,
  REPLACEMENT_DEFAULT_LEAD_TIME_HOURS: 24,
  REPLACEMENT_MAX_ATTEMPTS: 5,
  REPLACEMENT_BACKOFF_MINUTES: [15, 60, 180, 360, 720] as readonly number[],
  REPLACEMENT_SWEEP_BATCH_SIZE: 25,
  MAX_LIST_LIMIT: 100,
} as const;

const ALLOWED_RETENTION_DAYS = new Set([0, 7, 30, 90]);
const ALLOWED_CLIENT_AUDIT_EVENTS = new Set<PrivacyEventType>([
  "LOGIN",
  "ADAPTER_CHECKED",
]);

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
const SAFE_PROVIDER_KEY_REGEX = /^[a-z0-9_\-]+$/;
const SAFE_PROVIDER_MSG_ID_REGEX = /^[a-zA-Z0-9._:\-]+$/;
// ITU-T E.164 country calling code: '+' diikuti 1..3 digit dengan digit pertama non-nol.
const E164_COUNTRY_CODE_REGEX = /^\+[1-9][0-9]{0,2}$/;
// ITU-T E.164 Indonesia (+62) diikuti digit pertama non-nol dan 7..12 digit.
const INDONESIA_E164_REGEX = /^\+62[1-9][0-9]{7,12}$/;
// Nomor virtual/pengujian internal VoIPBIN berawalan +899 (bukan SMS seluler eksternal).
const VOIPBIN_VIRTUAL_REGEX = /^\+899[0-9]{4,14}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const textEncoder = new TextEncoder();

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeText(raw: string): string {
  return raw.replace(CONTROL_CHARS_REGEX, "").trim();
}

export function isValidDocId(id: string): boolean {
  return (
    typeof id === "string" &&
    id.length >= LIMITS.REQUEST_ID_MIN &&
    id.length <= LIMITS.REQUEST_ID_MAX &&
    SAFE_DOC_ID_REGEX.test(id)
  );
}

export function isValidProviderReferenceId(raw: string): boolean {
  return (
    typeof raw === "string" &&
    raw.trim().length >= 1 &&
    raw.trim().length <= LIMITS.PROVIDER_REF_ID_MAX &&
    SAFE_PROVIDER_MSG_ID_REGEX.test(raw.trim())
  );
}

export function normalizeE164CountryCode(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.trim();
  if (!E164_COUNTRY_CODE_REGEX.test(compact)) {
    return null;
  }
  return compact;
}

export function normalizeIndonesianE164(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.trim().replace(/[\s\-().]/g, "");
  if (!INDONESIA_E164_REGEX.test(compact)) {
    return null;
  }
  return compact;
}

export function isValidIndonesianE164(raw: string): boolean {
  return normalizeIndonesianE164(raw) !== null;
}

export function normalizeVoipbinVirtualNumber(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.trim().replace(/[\s\-().]/g, "");
  if (!VOIPBIN_VIRTUAL_REGEX.test(compact)) {
    return null;
  }
  return compact;
}

export function isValidUuid(raw: string | null | undefined): boolean {
  return typeof raw === "string" && UUID_REGEX.test(raw.trim());
}

export function normalizeHttpsBaseUrl(
  raw: string | null | undefined,
  fallback: string
): string | null {
  const candidate = (typeof raw === "string" && raw.trim().length > 0 ? raw : fallback)
    .trim()
    .replace(/\/+$/, "");
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    if (parsed.search || parsed.hash) return null;
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function isJsonContentType(contentType: string | null | undefined): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().split(";")[0].trim() === "application/json";
}

export function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, LIMITS.PHOTO_URL_MAX);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isProcessingLockStale(
  processingStartedAtMs: number | null | undefined,
  nowMs: number = Date.now(),
  staleThresholdMs: number = LIMITS.PROCESSING_STALE_MS
): boolean {
  if (
    typeof processingStartedAtMs !== "number" ||
    !Number.isFinite(processingStartedAtMs) ||
    processingStartedAtMs <= 0
  ) {
    return true;
  }
  return nowMs - processingStartedAtMs >= staleThresholdMs;
}

export function isExpiredMillis(
  expiresAtMs: number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (expiresAtMs === null || expiresAtMs === undefined) {
    return false;
  }
  return Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
}

export async function sha256Bytes(input: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    textEncoder.encode(input)
  );
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export async function buildAllocatedNumberId(
  uid: string,
  requestId: string
): Promise<string> {
  const hash = await sha256Hex(`${uid}:${requestId}`);
  return `num_${hash.slice(0, 32)}`;
}

export async function buildWebhookEventId(
  providerKey: string,
  providerMessageId: string
): Promise<string> {
  const hash = await sha256Hex(`${providerKey}:${providerMessageId}`);
  return `evt_${hash.slice(0, 48)}`;
}

export async function buildMessageId(
  providerKey: string,
  providerMessageId: string
): Promise<string> {
  const hash = await sha256Hex(`${providerKey}:${providerMessageId}`);
  return `msg_${hash.slice(0, 40)}`;
}

export async function buildRandomId(prefix: string): Promise<string> {
  const raw = new Uint8Array(12);
  crypto.getRandomValues(raw);
  let hex = "";
  for (let i = 0; i < raw.length; i++) {
    hex += raw[i].toString(16).padStart(2, "0");
  }
  return `${prefix}_${hex}`;
}

/**
 * Perbandingan token constant-time berbasis digest SHA-256 tetap (32 byte)
 * agar tidak membocorkan panjang maupun prefix token rahasia webhook.
 */
export async function timingSafeTokenEqual(
  expected: string,
  actual: string
): Promise<boolean> {
  if (!expected || !actual) return false;
  if (actual.length > LIMITS.HEADER_TOKEN_MAX) return false;
  const [expectedDigest, actualDigest] = await Promise.all([
    sha256Bytes(expected),
    sha256Bytes(actual),
  ]);
  let diff = 0;
  for (let i = 0; i < expectedDigest.length; i++) {
    diff |= expectedDigest[i] ^ actualDigest[i];
  }
  return diff === 0;
}

/**
 * Verifikasi HMAC-SHA256 webhook signature (mendukung format "sha256=<hex>" atau "<hex>")
 * secara constant-time terhadap raw body bytes.
 */
export async function verifyHmacSha256Signature(
  secret: string,
  rawBody: string,
  signatureHeader: string
): Promise<boolean> {
  const cleanSecret = secret.trim();
  const cleanHeader = signatureHeader.trim();
  if (!cleanSecret || !cleanHeader || cleanHeader.length > LIMITS.HEADER_TOKEN_MAX) {
    return false;
  }
  const hexCandidate = cleanHeader.toLowerCase().startsWith("sha256=")
    ? cleanHeader.slice(7).trim()
    : cleanHeader;
  if (!/^[0-9a-f]{64}$/i.test(hexCandidate)) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(cleanSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(rawBody)
  );
  const computedBytes = new Uint8Array(sigBuf);
  let diff = 0;
  for (let i = 0; i < 32; i++) {
    const expectedByte = parseInt(hexCandidate.slice(i * 2, i * 2 + 2), 16);
    diff |= computedBytes[i] ^ expectedByte;
  }
  return diff === 0;
}

export function extractOtpCode(messageBody: string): string | null {
  if (typeof messageBody !== "string" || !messageBody.trim()) return null;
  const contextual = messageBody.match(
    /(?:otp|kode|code|pin|verifikasi|verification|rahasia)[^0-9]{0,24}(\b\d{4,8}\b)/i
  );
  if (contextual?.[1]) return contextual[1];
  const standalone = messageBody.match(/\b(\d{6}|\d{4})\b/);
  return standalone?.[1] ?? null;
}

export interface RateLimitEvaluationInput {
  nowMs: number;
  lastRequestMs: number;
  windowStartMs: number;
  currentCount: number;
}

export type RateLimitEvaluationResult =
  | {
      allowed: true;
      nextWindowStartMs: number;
      nextLastRequestMs: number;
      nextCount: number;
    }
  | {
      allowed: false;
      reason: "COOLDOWN" | "WINDOW_QUOTA";
      retryAfterSeconds: number;
      message: string;
    };

export function evaluateRateLimit(
  input: RateLimitEvaluationInput,
  maxPerWindow: number = LIMITS.RATE_LIMIT_MAX_PER_WINDOW,
  windowMs: number = LIMITS.RATE_LIMIT_WINDOW_MS,
  cooldownMs: number = LIMITS.RATE_LIMIT_COOLDOWN_MS
): RateLimitEvaluationResult {
  const { nowMs, lastRequestMs, windowStartMs, currentCount } = input;
  const safeLastMs =
    Number.isFinite(lastRequestMs) && lastRequestMs > 0 ? lastRequestMs : 0;
  const safeWindowStartMs =
    Number.isFinite(windowStartMs) && windowStartMs > 0 ? windowStartMs : nowMs;
  const safeCount =
    Number.isFinite(currentCount) && currentCount > 0 ? Math.floor(currentCount) : 0;

  if (safeLastMs > 0 && nowMs - safeLastMs < cooldownMs) {
    const waitSec = Math.max(
      1,
      Math.ceil((cooldownMs - (nowMs - safeLastMs)) / 1000)
    );
    return {
      allowed: false,
      reason: "COOLDOWN",
      retryAfterSeconds: waitSec,
      message: `Terlalu cepat. Tunggu ${waitSec} detik sebelum mengajukan permintaan nomor lagi.`,
    };
  }

  const windowExpired = nowMs - safeWindowStartMs >= windowMs;
  const nextWindowStartMs = windowExpired ? nowMs : safeWindowStartMs;
  const nextCount = windowExpired ? 1 : safeCount + 1;

  if (nextCount > maxPerWindow) {
    const waitSec = Math.max(
      1,
      Math.ceil((windowMs - (nowMs - nextWindowStartMs)) / 1000)
    );
    return {
      allowed: false,
      reason: "WINDOW_QUOTA",
      retryAfterSeconds: waitSec,
      message: `Batas permintaan nomor tercapai (${maxPerWindow} per jam). Coba lagi nanti.`,
    };
  }

  return {
    allowed: true,
    nextWindowStartMs,
    nextLastRequestMs: nowMs,
    nextCount,
  };
}

export function validateNumberRequestInput(
  raw: unknown,
  defaultProviderKey: string
): { ok: true; value: ValidatedNumberRequestInput } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Payload permintaan nomor harus berupa objek JSON." };
  }

  const requestId = typeof raw.requestId === "string" ? raw.requestId.trim() : "";
  if (!isValidDocId(requestId)) {
    return {
      ok: false,
      message:
        "requestId wajib 1–128 karakter alfanumerik, strip (-), atau garis bawah (_).",
    };
  }

  const preferredTypeRaw =
    typeof raw.preferredType === "string"
      ? raw.preferredType.trim()
      : "PERMANENT_FREE";
  if (
    preferredTypeRaw !== "PERMANENT_FREE" &&
    preferredTypeRaw !== "EXCLUSIVE_DEDICATED"
  ) {
    return {
      ok: false,
      message: "preferredType harus PERMANENT_FREE atau EXCLUSIVE_DEDICATED.",
    };
  }
  const preferredType: PreferredNumberType = preferredTypeRaw;

  const purposeRaw =
    typeof raw.purpose === "string"
      ? sanitizeText(raw.purpose)
      : "Verifikasi layanan pribadi";
  if (
    purposeRaw.length < LIMITS.PURPOSE_MIN ||
    purposeRaw.length > LIMITS.PURPOSE_MAX
  ) {
    return {
      ok: false,
      message: `Tujuan penggunaan harus ${LIMITS.PURPOSE_MIN}–${LIMITS.PURPOSE_MAX} karakter.`,
    };
  }

  const providerKeyRaw =
    typeof raw.providerKey === "string" && raw.providerKey.trim().length > 0
      ? raw.providerKey.trim().toLowerCase()
      : defaultProviderKey.trim().toLowerCase();
  if (
    providerKeyRaw.length < LIMITS.PROVIDER_KEY_MIN ||
    providerKeyRaw.length > LIMITS.PROVIDER_KEY_MAX ||
    !SAFE_PROVIDER_KEY_REGEX.test(providerKeyRaw)
  ) {
    return { ok: false, message: "providerKey tidak valid." };
  }

  let countryCode = "+62";
  if (raw.countryCode !== undefined && raw.countryCode !== null && raw.countryCode !== "") {
    if (typeof raw.countryCode !== "string") {
      return { ok: false, message: "countryCode harus berupa string kode negara E.164 (contoh: +62, +1)." };
    }
    const normalizedCc = normalizeE164CountryCode(raw.countryCode);
    if (!normalizedCc) {
      return {
        ok: false,
        message: "countryCode wajib berformat kode negara E.164 (+ diikuti 1–3 digit, contoh: +62, +1, +44).",
      };
    }
    countryCode = normalizedCc;
  }

  return {
    ok: true,
    value: {
      requestId,
      countryCode,
      preferredType,
      purpose: purposeRaw,
      providerKey: providerKeyRaw,
    },
  };
}

export function validateSmsWebhookPayload(
  raw: unknown,
  rawByteLength: number,
  nowMs: number = Date.now()
): { ok: true; value: ValidatedSmsWebhookPayload } | { ok: false; message: string } {
  if (rawByteLength > LIMITS.WEBHOOK_MAX_RAW_BYTES) {
    return {
      ok: false,
      message: `Ukuran payload melebihi batas maksimum ${LIMITS.WEBHOOK_MAX_RAW_BYTES} byte.`,
    };
  }
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Payload webhook wajib berupa objek JSON." };
  }

  const providerKey =
    typeof raw.providerKey === "string" ? raw.providerKey.trim().toLowerCase() : "";
  if (
    providerKey.length < LIMITS.PROVIDER_KEY_MIN ||
    providerKey.length > LIMITS.PROVIDER_KEY_MAX ||
    !SAFE_PROVIDER_KEY_REGEX.test(providerKey)
  ) {
    return { ok: false, message: "providerKey tidak valid atau kosong." };
  }

  const providerMessageId =
    typeof raw.providerMessageId === "string" ? raw.providerMessageId.trim() : "";
  if (
    providerMessageId.length < LIMITS.PROVIDER_MSG_ID_MIN ||
    providerMessageId.length > LIMITS.PROVIDER_MSG_ID_MAX ||
    !SAFE_PROVIDER_MSG_ID_REGEX.test(providerMessageId)
  ) {
    return { ok: false, message: "providerMessageId tidak valid atau kosong." };
  }

  const recipientRaw =
    typeof raw.recipientNumber === "string" ? raw.recipientNumber : "";
  const recipientNumber = normalizeIndonesianE164(recipientRaw);
  if (!recipientNumber) {
    return {
      ok: false,
      message: "recipientNumber wajib berformat E.164 Indonesia (+62xxxxxxxxxx).",
    };
  }

  const sender = typeof raw.sender === "string" ? sanitizeText(raw.sender) : "";
  if (sender.length < LIMITS.SENDER_MIN || sender.length > LIMITS.SENDER_MAX) {
    return {
      ok: false,
      message: `sender wajib ${LIMITS.SENDER_MIN}–${LIMITS.SENDER_MAX} karakter.`,
    };
  }

  const body = typeof raw.body === "string" ? sanitizeText(raw.body) : "";
  if (body.length < LIMITS.SMS_BODY_MIN || body.length > LIMITS.SMS_BODY_MAX) {
    return {
      ok: false,
      message: `Isi SMS (body) wajib ${LIMITS.SMS_BODY_MIN}–${LIMITS.SMS_BODY_MAX} karakter.`,
    };
  }

  let receivedAtMs = nowMs;
  if (raw.receivedAt !== undefined && raw.receivedAt !== null) {
    if (typeof raw.receivedAt !== "string") {
      return { ok: false, message: "receivedAt harus berupa string ISO-8601." };
    }
    const parsedMs = Date.parse(raw.receivedAt);
    if (Number.isNaN(parsedMs)) {
      return { ok: false, message: "Format tanggal receivedAt tidak valid." };
    }
    if (parsedMs > nowMs + 5 * 60 * 1000) {
      return { ok: false, message: "receivedAt tidak boleh berada di masa depan." };
    }
    receivedAtMs = parsedMs;
  }

  return {
    ok: true,
    value: {
      providerKey,
      providerMessageId,
      recipientNumber,
      sender,
      body,
      receivedAtMs,
    },
  };
}

export function validatePrivacySettingsInput(
  raw: unknown
): { ok: true; value: ValidatedPrivacySettingsInput } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Payload pengaturan privasi harus berupa objek JSON." };
  }
  const fields = [
    "maskOtpByDefault",
    "maskNumbersOnDashboard",
    "hideMessagePreview",
    "otpHighlightEnabled",
    "privacyAuditEnabled",
  ] as const;
  for (const key of fields) {
    if (typeof raw[key] !== "boolean") {
      return { ok: false, message: `Field ${key} wajib berupa boolean.` };
    }
  }
  const autoDeleteDays = raw.autoDeleteDays;
  if (
    typeof autoDeleteDays !== "number" ||
    !Number.isInteger(autoDeleteDays) ||
    !ALLOWED_RETENTION_DAYS.has(autoDeleteDays)
  ) {
    return {
      ok: false,
      message: "autoDeleteDays hanya boleh bernilai 0, 7, 30, atau 90.",
    };
  }

  return {
    ok: true,
    value: {
      maskOtpByDefault: raw.maskOtpByDefault as boolean,
      maskNumbersOnDashboard: raw.maskNumbersOnDashboard as boolean,
      hideMessagePreview: raw.hideMessagePreview as boolean,
      autoDeleteDays,
      otpHighlightEnabled: raw.otpHighlightEnabled as boolean,
      privacyAuditEnabled: raw.privacyAuditEnabled as boolean,
    },
  };
}

export function validateClientAuditEventInput(
  raw: unknown
): { ok: true; value: { eventType: PrivacyEventType; summary: string } } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "Payload log audit harus berupa objek JSON." };
  }
  const eventType = typeof raw.eventType === "string" ? raw.eventType.trim() : "";
  if (!ALLOWED_CLIENT_AUDIT_EVENTS.has(eventType as PrivacyEventType)) {
    return { ok: false, message: "Jenis event audit tidak diizinkan dari klien." };
  }
  const summary =
    typeof raw.summary === "string"
      ? sanitizeText(raw.summary).slice(0, LIMITS.AUDIT_SUMMARY_MAX)
      : "";
  if (!summary) {
    return { ok: false, message: "Ringkasan audit tidak boleh kosong." };
  }
  return {
    ok: true,
    value: {
      eventType: eventType as PrivacyEventType,
      summary,
    },
  };
}
