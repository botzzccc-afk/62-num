import * as crypto from "node:crypto";
import {
  PreferredNumberType,
  ValidatedNumberRequestInput,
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
  WEBHOOK_MAX_RAW_BYTES: 16 * 1024,
  HEADER_TOKEN_MAX: 512,
  RATE_LIMIT_MAX_PER_WINDOW: 5,
  RATE_LIMIT_WINDOW_MS: 60 * 60 * 1000,
  RATE_LIMIT_COOLDOWN_MS: 15 * 1000,
  PROCESSING_STALE_MS: 2 * 60 * 1000,
  MAX_PROCESSING_ATTEMPTS: 3,
} as const;

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;
const SAFE_PROVIDER_KEY_REGEX = /^[a-z0-9_\-]+$/;
const SAFE_PROVIDER_MSG_ID_REGEX = /^[a-zA-Z0-9._:\-]+$/;
// ITU-T E.164 Indonesia (+62) followed by non-zero leading subscriber digit and 7..12 digits (10..15 total digits).
const INDONESIA_E164_REGEX = /^\+62[1-9][0-9]{7,12}$/;
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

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

export function isJsonContentType(contentType: string | undefined): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().split(";")[0].trim() === "application/json";
}

export function isProcessingLockStale(
  processingStartedAtMs: unknown,
  nowMs: number = Date.now(),
  staleThresholdMs: number = LIMITS.PROCESSING_STALE_MS
): boolean {
  if (typeof processingStartedAtMs !== "number" || !Number.isFinite(processingStartedAtMs)) {
    return true;
  }
  if (processingStartedAtMs <= 0) {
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

/**
 * Deterministic SHA-256 Firestore document ID helper (safe for E.164 & webhook event keys).
 */
export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function buildNumberRegistryDocId(e164Number: string): string {
  return `idn_${sha256Hex(e164Number).slice(0, 40)}`;
}

export function buildWebhookEventDocId(
  providerKey: string,
  providerMessageId: string
): string {
  return `evt_${sha256Hex(`${providerKey}:${providerMessageId}`).slice(0, 48)}`;
}

export function buildMessageDocId(
  providerKey: string,
  providerMessageId: string
): string {
  return `msg_${sha256Hex(`${providerKey}:${providerMessageId}`).slice(0, 40)}`;
}

export function timingSafeTokenEqual(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  if (actual.length > LIMITS.HEADER_TOKEN_MAX) return false;
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    // Perform dummy comparison to keep timing uniform across mismatches.
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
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
  const safeLastMs = Number.isFinite(lastRequestMs) && lastRequestMs > 0 ? lastRequestMs : 0;
  const safeWindowStartMs =
    Number.isFinite(windowStartMs) && windowStartMs > 0 ? windowStartMs : nowMs;
  const safeCount =
    Number.isFinite(currentCount) && currentCount > 0 ? Math.floor(currentCount) : 0;

  if (safeLastMs > 0 && nowMs - safeLastMs < cooldownMs) {
    const waitSec = Math.max(1, Math.ceil((cooldownMs - (nowMs - safeLastMs)) / 1000));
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
    const waitSec = Math.max(1, Math.ceil((windowMs - (nowMs - nextWindowStartMs)) / 1000));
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
      message: "requestId wajib 1–128 karakter alfanumerik, strip (-), atau garis bawah (_).",
    };
  }

  const preferredTypeRaw =
    typeof raw.preferredType === "string" ? raw.preferredType.trim() : "PERMANENT_FREE";
  if (preferredTypeRaw !== "PERMANENT_FREE" && preferredTypeRaw !== "EXCLUSIVE_DEDICATED") {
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
  if (purposeRaw.length < LIMITS.PURPOSE_MIN || purposeRaw.length > LIMITS.PURPOSE_MAX) {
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
    return {
      ok: false,
      message: "providerKey tidak valid.",
    };
  }

  return {
    ok: true,
    value: {
      requestId,
      preferredType,
      purpose: purposeRaw,
      providerKey: providerKeyRaw,
    },
  };
}

export function validateSmsWebhookPayload(
  raw: unknown,
  rawByteLength: number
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

  let receivedAtIso: string | null = null;
  if (raw.receivedAt !== undefined && raw.receivedAt !== null) {
    if (typeof raw.receivedAt !== "string") {
      return { ok: false, message: "receivedAt harus berupa string ISO-8601." };
    }
    const parsedMs = Date.parse(raw.receivedAt);
    if (Number.isNaN(parsedMs)) {
      return { ok: false, message: "Format tanggal receivedAt tidak valid." };
    }
    // Reject future timestamps (> 5 minutes clock skew).
    if (parsedMs > Date.now() + 5 * 60 * 1000) {
      return { ok: false, message: "receivedAt tidak boleh berada di masa depan." };
    }
    receivedAtIso = new Date(parsedMs).toISOString();
  }

  return {
    ok: true,
    value: {
      providerKey,
      providerMessageId,
      recipientNumber,
      sender,
      body,
      receivedAtIso,
    },
  };
}
