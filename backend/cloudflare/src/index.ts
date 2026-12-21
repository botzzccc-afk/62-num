import {
  PROVIDER_NOT_CONFIGURED_REASON,
  ProviderAdapterRegistry,
  createDefaultProviderRegistry,
  meetsStrictFreePermanentRequirements,
} from "./adapters";
import {
  appendPrivacyLog,
  ensureUserProfile,
  getRateLimitRow,
  listNumberRequests,
  listPrivacyLogs,
  listSmsMessages,
  listVirtualNumbers,
  mapNumberRequestDto,
  mapPrivacyLogDto,
  mapProfileDto,
  mapSmsMessageDto,
  mapVirtualNumberDto,
  updateUserPrivacy,
} from "./db";
import { AuthError, FirebaseIdTokenVerifier } from "./firebaseAuth";
import type {
  Env,
  NumberRequestRow,
  ProvisionOutcome,
  VerifiedFirebaseUser,
  VirtualNumberRow,
  WhatsappSupportStatus,
} from "./types";
import {
  LIMITS,
  buildAllocatedNumberId,
  buildMessageId,
  buildWebhookEventId,
  evaluateRateLimit,
  extractOtpCode,
  isExpiredMillis,
  isJsonContentType,
  isPlainObject,
  isProcessingLockStale,
  isValidDocId,
  isValidProviderReferenceId,
  normalizeIndonesianE164,
  timingSafeTokenEqual,
  validateClientAuditEventInput,
  validateNumberRequestInput,
  validatePrivacySettingsInput,
  validateSmsWebhookPayload,
} from "./validation";

export interface WorkerAppOptions {
  authVerifier?: FirebaseIdTokenVerifier;
  providerRegistry?: ProviderAdapterRegistry;
  nowMs?: () => number;
}

const DEFAULT_FIREBASE_PROJECT_ID = "gen-lang-client-0300799252";
const DEFAULT_PROVIDER_ADAPTER = "none_configured";

function parseAllowedOrigins(raw: string | undefined): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== "*")
  );
}

function buildSecurityHeaders(
  request: Request,
  env: Env,
  isAuthenticatedRoute: boolean
): Headers {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });

  // Tidak pernah memakai wildcard CORS (*) pada endpoint terautentikasi.
  const origin = request.headers.get("origin");
  if (origin) {
    const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);
    if (allowed.has(origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Vary", "Origin");
      headers.set(
        "Access-Control-Allow-Methods",
        "GET, POST, PUT, PATCH, DELETE, OPTIONS"
      );
      headers.set(
        "Access-Control-Allow-Headers",
        isAuthenticatedRoute
          ? "Authorization, Content-Type"
          : "Content-Type, x-provider-token"
      );
    }
  }
  return headers;
}

function jsonResponse(
  status: number,
  body: unknown,
  request: Request,
  env: Env,
  isAuthenticatedRoute = true
): Response {
  const headers = buildSecurityHeaders(request, env, isAuthenticatedRoute);
  return new Response(JSON.stringify(body), { status, headers });
}

async function readBoundedJson(
  request: Request,
  maxBytes: number
): Promise<
  | { ok: true; data: unknown; byteLength: number }
  | { ok: false; status: number; message: string }
> {
  if (!isJsonContentType(request.headers.get("content-type"))) {
    return {
      ok: false,
      status: 415,
      message: "Content-Type wajib application/json.",
    };
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      status: 400,
      message: "Gagal membaca isi permintaan.",
    };
  }

  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength > maxBytes) {
    return {
      ok: false,
      status: 400,
      message: `Ukuran payload melebihi batas maksimum ${maxBytes} byte.`,
    };
  }

  if (!rawText.trim()) {
    return {
      ok: false,
      status: 400,
      message: "Body JSON tidak boleh kosong.",
    };
  }

  try {
    return {
      ok: true,
      data: JSON.parse(rawText),
      byteLength,
    };
  } catch {
    return {
      ok: false,
      status: 400,
      message: "Format JSON tidak valid.",
    };
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

/**
 * Rate limit atomik per UID di Cloudflare D1 (cooldown 15 detik, maks 5 per jam).
 */
async function enforceRateLimitD1(
  db: D1Database,
  uid: string,
  nowMs: number
): Promise<
  | { allowed: true }
  | { allowed: false; reason: "COOLDOWN" | "WINDOW_QUOTA"; retryAfterSeconds: number; message: string }
> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await db
      .prepare(
        `INSERT INTO rate_limits (user_id, window_start_ms, last_request_ms, count, updated_at)
         VALUES (?, ?, 0, 0, ?)
         ON CONFLICT (user_id) DO NOTHING`
      )
      .bind(uid, nowMs, nowMs)
      .run();

    const row = await getRateLimitRow(db, uid);
    const currentLast = row?.last_request_ms ?? 0;
    const currentWindowStart = row?.window_start_ms ?? nowMs;
    const currentCount = row?.count ?? 0;

    const decision = evaluateRateLimit({
      nowMs,
      lastRequestMs: currentLast,
      windowStartMs: currentWindowStart,
      currentCount,
    });

    if (!decision.allowed) {
      return decision;
    }

    const updated = await db
      .prepare(
        `UPDATE rate_limits
         SET window_start_ms = ?,
             last_request_ms = ?,
             count = ?,
             updated_at = ?
         WHERE user_id = ?
           AND last_request_ms = ?
           AND count = ?`
      )
      .bind(
        decision.nextWindowStartMs,
        decision.nextLastRequestMs,
        decision.nextCount,
        nowMs,
        uid,
        currentLast,
        currentCount
      )
      .run();

    if (updated.meta.changes === 1) {
      return { allowed: true };
    }
  }

  return {
    allowed: false,
    reason: "COOLDOWN",
    retryAfterSeconds: 2,
    message: "Terlalu banyak permintaan bersamaan. Coba lagi sebentar.",
  };
}

function isRetryableFailure(row: NumberRequestRow): boolean {
  return (
    row.status === "UNAVAILABLE" &&
    row.last_error === "PROVIDER_CALL_FAILED" &&
    row.processing_attempt < LIMITS.MAX_PROCESSING_ATTEMPTS
  );
}

async function handleRequestIndonesianNumber(
  request: Request,
  env: Env,
  user: VerifiedFirebaseUser,
  providerRegistry: ProviderAdapterRegistry,
  nowMs: number
): Promise<Response> {
  const uid = user.uid;
  const bodyRes = await readBoundedJson(request, LIMITS.API_MAX_RAW_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(bodyRes.status, { error: bodyRes.message }, request, env);
  }

  const defaultAdapterKey = (env.PROVIDER_ADAPTER ?? DEFAULT_PROVIDER_ADAPTER).trim();
  const parsed = validateNumberRequestInput(bodyRes.data, defaultAdapterKey);
  if (!parsed.ok) {
    return jsonResponse(400, { error: parsed.message }, request, env);
  }

  const { requestId, preferredType, purpose, providerKey } = parsed.value;
  const allocatedNumberId = await buildAllocatedNumberId(uid, requestId);

  // Fase 1: Cek idempotensi, rekonsiliasi nomor teralokasi, dan deteksi stale PROCESSING.
  const existingNumber = await env.DB
    .prepare(`SELECT id, user_id FROM virtual_numbers WHERE id = ? LIMIT 1`)
    .bind(allocatedNumberId)
    .first<{ id: string; user_id: string }>();

  if (existingNumber) {
    if (existingNumber.user_id !== uid) {
      return jsonResponse(403, { error: "Kepemilikan nomor tidak sesuai." }, request, env);
    }
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'FULFILLED',
             allocated_number_id = ?,
             status_note = 'Rekonsiliasi otomatis: nomor resmi sudah teralokasi sebelumnya.',
             updated_at = ?
         WHERE user_id = ? AND id = ? AND status != 'FULFILLED'`
      )
      .bind(existingNumber.id, nowMs, uid, requestId)
      .run();

    return jsonResponse(
      200,
      {
        requestId,
        status: "FULFILLED",
        idempotentReplay: true,
        statusNote: "Nomor resmi sudah teralokasi sebelumnya untuk requestId ini.",
        numberId: existingNumber.id,
      },
      request,
      env
    );
  }

  const existingReq = await env.DB
    .prepare(`SELECT * FROM number_requests WHERE user_id = ? AND id = ? LIMIT 1`)
    .bind(uid, requestId)
    .first<NumberRequestRow>();

  if (existingReq) {
    if (existingReq.status === "PROCESSING") {
      const stale = isProcessingLockStale(existingReq.processing_started_at_ms, nowMs);
      if (!stale) {
        return jsonResponse(
          200,
          {
            requestId,
            status: "PROCESSING",
            idempotentReplay: true,
            statusNote: existingReq.status_note ?? "Permintaan masih diproses oleh server.",
            numberId: null,
          },
          request,
          env
        );
      }

      if (existingReq.processing_attempt >= LIMITS.MAX_PROCESSING_ATTEMPTS) {
        const exhaustedNote =
          "Pemulihan dihentikan setelah beberapa percobaan gagal. Silakan ajukan requestId baru.";
        await env.DB
          .prepare(
            `UPDATE number_requests
             SET status = 'UNAVAILABLE',
                 status_note = ?,
                 last_error = 'PROCESSING_TIMEOUT_EXHAUSTED',
                 updated_at = ?
             WHERE user_id = ? AND id = ? AND status = 'PROCESSING'`
          )
          .bind(exhaustedNote, nowMs, uid, requestId)
          .run();

        return jsonResponse(
          200,
          {
            requestId,
            status: "UNAVAILABLE",
            idempotentReplay: true,
            statusNote: exhaustedNote,
            numberId: null,
          },
          request,
          env
        );
      }
    } else if (
      existingReq.status === "FULFILLED" ||
      existingReq.status === "PROVIDER_NOT_CONFIGURED" ||
      existingReq.status === "CANCELLED" ||
      (existingReq.status === "UNAVAILABLE" && !isRetryableFailure(existingReq))
    ) {
      return jsonResponse(
        200,
        {
          requestId,
          status: existingReq.status,
          idempotentReplay: true,
          statusNote: existingReq.status_note,
          numberId: existingReq.allocated_number_id,
        },
        request,
        env
      );
    }
  }

  // Fase 2: Terapkan rate limiting hanya untuk eksekusi baru / pemulihan / retry aman.
  const rateDecision = await enforceRateLimitD1(env.DB, uid, nowMs);
  if (!rateDecision.allowed) {
    return jsonResponse(
      429,
      {
        error: rateDecision.message,
        reason: rateDecision.reason,
        retryAfterSeconds: rateDecision.retryAfterSeconds,
      },
      request,
      env
    );
  }

  // Fase 3: Kunci status ke PROCESSING secara atomik.
  let lockAcquired = false;
  if (!existingReq) {
    const ins = await env.DB
      .prepare(
        `INSERT INTO number_requests (
           id, user_id, country_code, preferred_type, purpose, provider_key,
           status, status_note, processing_started_at_ms, processing_attempt,
           created_at, updated_at
         ) VALUES (?, ?, '+62', ?, ?, ?, 'PROCESSING', ?, ?, 1, ?, ?)
         ON CONFLICT (user_id, id) DO NOTHING`
      )
      .bind(
        requestId,
        uid,
        preferredType,
        purpose,
        providerKey,
        "Permintaan dibuat aman dan sedang memeriksa provider resmi.",
        nowMs,
        nowMs,
        nowMs
      )
      .run();
    lockAcquired = ins.meta.changes === 1;
  } else {
    const staleBeforeMs = nowMs - LIMITS.PROCESSING_STALE_MS;
    const upd = await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'PROCESSING',
             status_note = 'Memulihkan atau mencoba ulang permintaan secara aman.',
             processing_started_at_ms = ?,
             processing_attempt = processing_attempt + 1,
             last_error = NULL,
             updated_at = ?
         WHERE user_id = ?
           AND id = ?
           AND (
             status = 'PENDING_PROVIDER'
             OR (status = 'PROCESSING' AND (processing_started_at_ms IS NULL OR processing_started_at_ms <= ?) AND processing_attempt < ?)
             OR (status = 'UNAVAILABLE' AND last_error = 'PROVIDER_CALL_FAILED' AND processing_attempt < ?)
           )`
      )
      .bind(
        nowMs,
        nowMs,
        uid,
        requestId,
        staleBeforeMs,
        LIMITS.MAX_PROCESSING_ATTEMPTS,
        LIMITS.MAX_PROCESSING_ATTEMPTS
      )
      .run();
    lockAcquired = upd.meta.changes === 1;
  }

  if (!lockAcquired) {
    const latest = await env.DB
      .prepare(`SELECT * FROM number_requests WHERE user_id = ? AND id = ? LIMIT 1`)
      .bind(uid, requestId)
      .first<NumberRequestRow>();
    return jsonResponse(
      200,
      {
        requestId,
        status: latest?.status ?? "PROCESSING",
        idempotentReplay: true,
        statusNote: latest?.status_note ?? "Permintaan sedang diproses.",
        numberId: latest?.allocated_number_id ?? null,
      },
      request,
      env
    );
  }

  // Fase 4: Pastikan profil tersedia untuk konsistensi audit log.
  await ensureUserProfile(env.DB, user, nowMs);

  // Fase 5: Validasi kapabilitas adapter secara jujur sebelum memanggil API eksternal.
  const adapter = providerRegistry.resolve(providerKey);
  const caps = adapter.capabilities;

  if (!caps.configured || !caps.supportsIndonesiaE164 || !caps.supportsInboundSms) {
    const note = (
      preferredType === "PERMANENT_FREE"
        ? PROVIDER_NOT_CONFIGURED_REASON
        : `PROVIDER_NOT_CONFIGURED: Provider (${caps.key}) belum dikonfigurasi untuk alokasi +62 dengan SMS masuk.`
    ).slice(0, LIMITS.STATUS_NOTE_MAX);

    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'PROVIDER_NOT_CONFIGURED',
             status_note = ?,
             provider_key = ?,
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(note, caps.key, nowMs, uid, requestId)
      .run();

    await appendPrivacyLog(
      env.DB,
      uid,
      "NUMBER_REQUESTED",
      `Permintaan +62 (${preferredType}) diproses Worker: PROVIDER_NOT_CONFIGURED.`,
      nowMs
    );

    return jsonResponse(
      200,
      {
        requestId,
        status: "PROVIDER_NOT_CONFIGURED",
        idempotentReplay: false,
        statusNote: note,
        whatsappEligible: false,
        whatsappSupportStatus: "UNVERIFIED" as WhatsappSupportStatus,
      },
      request,
      env
    );
  }

  if (
    preferredType === "PERMANENT_FREE" &&
    !meetsStrictFreePermanentRequirements(caps)
  ) {
    const note =
      "Provider terkonfigurasi tidak memenuhi syarat gratis, permanen, eksklusif, dan mendukung SMS masuk secara bersamaan.";
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'UNAVAILABLE',
             status_note = ?,
             provider_key = ?,
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(note, caps.key, nowMs, uid, requestId)
      .run();

    return jsonResponse(
      200,
      {
        requestId,
        status: "UNAVAILABLE",
        idempotentReplay: false,
        statusNote: note,
        whatsappEligible: false,
        whatsappSupportStatus: "UNVERIFIED" as WhatsappSupportStatus,
      },
      request,
      env
    );
  }

  // Fase 6: Panggil adapter provider resmi memakai secret Cloudflare Worker.
  let outcome: ProvisionOutcome;
  try {
    outcome = await adapter.provisionIndonesianNumber({
      userId: uid,
      requestId,
      preferredType,
      purpose,
      apiKey: (env.PROVIDER_API_KEY ?? "").trim(),
      apiSecret: (env.PROVIDER_API_SECRET ?? "").trim(),
    });
  } catch (err) {
    console.error("Gagal memanggil adapter provider", {
      requestId,
      providerKey: caps.key,
      errorName: err instanceof Error ? err.name : "UnknownError",
    });
    const note =
      "Gagal menghubungi provider resmi. Tidak ada nomor dialokasikan; permintaan dapat dicoba ulang.";
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'UNAVAILABLE',
             status_note = ?,
             last_error = 'PROVIDER_CALL_FAILED',
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(note, nowMs, uid, requestId)
      .run();

    return jsonResponse(
      503,
      {
        error: note,
        requestId,
        status: "UNAVAILABLE",
        retryable: true,
      },
      request,
      env
    );
  }

  if (!outcome.allocated) {
    const safeReason = outcome.reason.slice(0, LIMITS.STATUS_NOTE_MAX);
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = ?,
             status_note = ?,
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(outcome.status, safeReason, nowMs, uid, requestId)
      .run();

    return jsonResponse(
      200,
      {
        requestId,
        status: outcome.status,
        idempotentReplay: false,
        statusNote: safeReason,
        whatsappEligible: false,
        whatsappSupportStatus: "UNVERIFIED" as WhatsappSupportStatus,
      },
      request,
      env
    );
  }

  const normalizedE164 = normalizeIndonesianE164(outcome.e164Number);
  if (
    !normalizedE164 ||
    !outcome.exclusive ||
    !outcome.inboundSmsSupported ||
    !isValidProviderReferenceId(outcome.providerReferenceId)
  ) {
    const note =
      "Alokasi ditolak: nomor dari provider tidak lolos validasi E.164 Indonesia (+62), eksklusivitas, SMS masuk, atau ID referensi.";
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'UNAVAILABLE',
             status_note = ?,
             last_error = 'PROVIDER_OUTCOME_INVALID',
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(note, nowMs, uid, requestId)
      .run();

    return jsonResponse(412, { error: note }, request, env);
  }

  const whatsappEvidenceRef =
    typeof outcome.whatsappEvidenceReference === "string" &&
    outcome.whatsappEvidenceReference.trim().length > 0
      ? outcome.whatsappEvidenceReference.trim().slice(0, LIMITS.STATUS_NOTE_MAX)
      : null;
  const whatsappVerified =
    outcome.whatsappOfficialEvidenceVerified === true && Boolean(whatsappEvidenceRef);
  const whatsappSupportStatus: WhatsappSupportStatus = whatsappVerified
    ? "OFFICIAL_VERIFIED"
    : "UNVERIFIED";

  try {
    await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO virtual_numbers (
             id, user_id, e164_number, provider_key, provider_name,
             number_type, status, exclusive, inbound_sms_supported,
             whatsapp_eligible, whatsapp_support_status, whatsapp_evidence_reference,
             label, expires_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', 1, 1, ?, ?, ?, 'Nomor Privat +62', ?, ?, ?)`
        )
        .bind(
          allocatedNumberId,
          uid,
          normalizedE164,
          caps.key,
          outcome.providerName.slice(0, LIMITS.LABEL_MAX),
          outcome.numberType,
          whatsappVerified ? 1 : 0,
          whatsappSupportStatus,
          whatsappEvidenceRef,
          outcome.expiresAtMs ?? null,
          nowMs,
          nowMs
        ),
      env.DB
        .prepare(
          `UPDATE number_requests
           SET status = 'FULFILLED',
               allocated_number_id = ?,
               status_note = ?,
               last_error = NULL,
               updated_at = ?
           WHERE user_id = ? AND id = ?`
        )
        .bind(
          allocatedNumberId,
          `Nomor resmi dialokasikan oleh ${outcome.providerName}.`.slice(
            0,
            LIMITS.STATUS_NOTE_MAX
          ),
          nowMs,
          uid,
          requestId
        ),
    ]);
  } catch (err) {
    const isDuplicate = isUniqueConstraintError(err);
    const note = isDuplicate
      ? "Nomor ini sudah terdaftar di akun lain dan tidak dapat dialokasikan ganda."
      : "Gagal menyimpan hasil alokasi nomor secara atomik.";
    await env.DB
      .prepare(
        `UPDATE number_requests
         SET status = 'UNAVAILABLE',
             status_note = ?,
             last_error = ?,
             updated_at = ?
         WHERE user_id = ? AND id = ?`
      )
      .bind(note, isDuplicate ? "NUMBER_ALREADY_EXISTS" : "ALLOCATION_PERSIST_FAILED", nowMs, uid, requestId)
      .run()
      .catch(() => {});

    return jsonResponse(isDuplicate ? 409 : 500, { error: note }, request, env);
  }

  return jsonResponse(
    200,
    {
      requestId,
      status: "FULFILLED",
      idempotentReplay: false,
      numberId: allocatedNumberId,
      whatsappEligible: whatsappVerified,
      whatsappSupportStatus,
    },
    request,
    env
  );
}

async function handleReceiveProviderSmsWebhook(
  request: Request,
  env: Env,
  nowMs: number
): Promise<Response> {
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" }, request, env, false);
  }

  const expectedToken = (env.PROVIDER_WEBHOOK_TOKEN ?? "").trim();
  const suppliedToken = (request.headers.get("x-provider-token") ?? "").trim();
  const tokenValid = await timingSafeTokenEqual(expectedToken, suppliedToken);
  if (!expectedToken || !tokenValid) {
    return jsonResponse(
      401,
      { error: "Unauthorized webhook signature" },
      request,
      env,
      false
    );
  }

  const bodyRes = await readBoundedJson(request, LIMITS.WEBHOOK_MAX_RAW_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(bodyRes.status, { error: bodyRes.message }, request, env, false);
  }

  const parsed = validateSmsWebhookPayload(bodyRes.data, bodyRes.byteLength, nowMs);
  if (!parsed.ok) {
    return jsonResponse(400, { error: parsed.message }, request, env, false);
  }

  const {
    providerKey,
    providerMessageId,
    recipientNumber,
    sender,
    body,
    receivedAtMs,
  } = parsed.value;

  const eventId = await buildWebhookEventId(providerKey, providerMessageId);
  const messageId = await buildMessageId(providerKey, providerMessageId);

  // 1. Cek duplikasi webhook lebih dulu.
  const existingEvent = await env.DB
    .prepare(
      `SELECT id FROM webhook_events WHERE provider_key = ? AND provider_message_id = ? LIMIT 1`
    )
    .bind(providerKey, providerMessageId)
    .first<{ id: string }>();
  if (existingEvent) {
    return jsonResponse(200, { ok: true, duplicate: true }, request, env, false);
  }

  // 2. Verifikasi kepemilikan nomor MURNI dari D1 (abaikan userId dari payload webhook).
  const numberRow = await env.DB
    .prepare(`SELECT * FROM virtual_numbers WHERE e164_number = ? LIMIT 1`)
    .bind(recipientNumber)
    .first<VirtualNumberRow>();

  if (!numberRow) {
    return jsonResponse(
      404,
      { error: "Nomor tujuan tidak terdaftar di sistem." },
      request,
      env,
      false
    );
  }
  if (!isValidDocId(numberRow.user_id) || numberRow.exclusive !== 1 || numberRow.inbound_sms_supported !== 1) {
    return jsonResponse(
      403,
      { error: "Verifikasi kepemilikan nomor gagal." },
      request,
      env,
      false
    );
  }
  if (numberRow.provider_key !== providerKey) {
    return jsonResponse(
      403,
      { error: "Provider tidak sesuai dengan kepemilikan nomor." },
      request,
      env,
      false
    );
  }
  if (numberRow.status !== "ACTIVE" || isExpiredMillis(numberRow.expires_at, nowMs)) {
    return jsonResponse(
      409,
      { error: "Nomor tujuan tidak aktif atau kedaluwarsa." },
      request,
      env,
      false
    );
  }

  // 3. Ekstraksi OTP hanya dilakukan setelah seluruh verifikasi kepemilikan sukses.
  const detectedOtp = extractOtpCode(body);

  try {
    await env.DB.batch([
      env.DB
        .prepare(
          `INSERT INTO webhook_events (id, provider_key, provider_message_id, message_doc_id, processed_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .bind(eventId, providerKey, providerMessageId, messageId, nowMs),
      env.DB
        .prepare(
          `INSERT INTO sms_messages (
             id, user_id, virtual_number_id, recipient_number, sender, body,
             detected_otp, has_otp, read, archived, pinned,
             provider_message_id, received_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?, ?)`
        )
        .bind(
          messageId,
          numberRow.user_id,
          numberRow.id,
          recipientNumber,
          sender,
          body,
          detectedOtp,
          detectedOtp ? 1 : 0,
          providerMessageId,
          receivedAtMs,
          nowMs,
          nowMs
        ),
    ]);
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return jsonResponse(200, { ok: true, duplicate: true }, request, env, false);
    }
    console.error("Gagal menyimpan webhook SMS masuk", {
      providerKey,
      errorName: err instanceof Error ? err.name : "UnknownError",
    });
    return jsonResponse(
      500,
      { error: "Terjadi kesalahan internal saat memproses SMS." },
      request,
      env,
      false
    );
  }

  return jsonResponse(
    201,
    {
      ok: true,
      duplicate: false,
      messageId,
      hasOtp: detectedOtp !== null,
    },
    request,
    env,
    false
  );
}

export function createWorkerApp(options: WorkerAppOptions = {}) {
  const authVerifier = options.authVerifier ?? new FirebaseIdTokenVerifier();
  const providerRegistry =
    options.providerRegistry ?? createDefaultProviderRegistry();
  const nowMsFn = options.nowMs ?? (() => Date.now());

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const method = request.method.toUpperCase();
      const nowMs = nowMsFn();

      if (method === "OPTIONS") {
        const isWebhook = path === "/receiveProviderSmsWebhook";
        return new Response(null, {
          status: 204,
          headers: buildSecurityHeaders(request, env, !isWebhook),
        });
      }

      // Endpoint publik status layanan (tanpa secret atau data pengguna).
      if (method === "GET" && path === "/health") {
        return jsonResponse(
          200,
          {
            ok: true,
            service: "private-number-62-worker",
            runtime: "cloudflare-workers-d1",
            firebaseProjectId: env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID,
            providerStatus: "PROVIDER_NOT_CONFIGURED",
          },
          request,
          env,
          false
        );
      }

      if (method === "GET" && path === "/api/providers") {
        return jsonResponse(
          200,
          {
            activeAdapterKey: env.PROVIDER_ADAPTER || DEFAULT_PROVIDER_ADAPTER,
            providerStatus: "PROVIDER_NOT_CONFIGURED",
            adapters: providerRegistry.listCapabilities(),
          },
          request,
          env,
          false
        );
      }

      // Endpoint webhook penyedia SMS (auth via x-provider-token secret).
      if (path === "/receiveProviderSmsWebhook") {
        return handleReceiveProviderSmsWebhook(request, env, nowMs);
      }

      // Seluruh endpoint di bawah wajib lolos verifikasi kriptografis Firebase ID Token.
      const projectId = (env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
      let user: VerifiedFirebaseUser;
      try {
        user = await authVerifier.verifyBearerHeader(
          request.headers.get("authorization"),
          projectId
        );
      } catch (err) {
        const status = err instanceof AuthError && err.code === "KEY_UNAVAILABLE" ? 503 : 401;
        const message =
          err instanceof AuthError
            ? err.message
            : "Autentikasi Firebase gagal.";
        return jsonResponse(
          status,
          {
            error: message,
            code: err instanceof AuthError ? err.code : "INVALID_TOKEN",
          },
          request,
          env
        );
      }

      const uid = user.uid;

      try {
        if (method === "POST" && path === "/requestIndonesianNumber") {
          return await handleRequestIndonesianNumber(
            request,
            env,
            user,
            providerRegistry,
            nowMs
          );
        }

        if (method === "GET" && path === "/api/bootstrap") {
          const profile = await ensureUserProfile(env.DB, user, nowMs);
          const [numbers, requests, messages, logs] = await Promise.all([
            listVirtualNumbers(env.DB, uid),
            listNumberRequests(env.DB, uid),
            listSmsMessages(env.DB, uid),
            listPrivacyLogs(env.DB, uid),
          ]);
          return jsonResponse(
            200,
            {
              profile: mapProfileDto(profile),
              virtualNumbers: numbers.map(mapVirtualNumberDto),
              numberRequests: requests.map(mapNumberRequestDto),
              messages: messages.map(mapSmsMessageDto),
              privacyLogs: logs.map(mapPrivacyLogDto),
            },
            request,
            env
          );
        }

        if ((method === "GET" || method === "POST") && path === "/api/me") {
          const profile = await ensureUserProfile(env.DB, user, nowMs);
          return jsonResponse(200, { profile: mapProfileDto(profile) }, request, env);
        }

        if (method === "PUT" && path === "/api/me/privacy") {
          const bodyRes = await readBoundedJson(request, LIMITS.API_MAX_RAW_BYTES);
          if (!bodyRes.ok) {
            return jsonResponse(bodyRes.status, { error: bodyRes.message }, request, env);
          }
          const parsed = validatePrivacySettingsInput(bodyRes.data);
          if (!parsed.ok) {
            return jsonResponse(400, { error: parsed.message }, request, env);
          }
          await ensureUserProfile(env.DB, user, nowMs);
          const updated = await updateUserPrivacy(env.DB, uid, parsed.value, nowMs);
          if (!updated) {
            return jsonResponse(404, { error: "Profil pengguna tidak ditemukan." }, request, env);
          }
          return jsonResponse(200, { profile: mapProfileDto(updated) }, request, env);
        }

        if (method === "GET" && path === "/api/numbers") {
          const numbers = await listVirtualNumbers(env.DB, uid);
          return jsonResponse(
            200,
            { virtualNumbers: numbers.map(mapVirtualNumberDto) },
            request,
            env
          );
        }

        if (method === "GET" && path === "/api/requests") {
          const requests = await listNumberRequests(env.DB, uid);
          return jsonResponse(
            200,
            { numberRequests: requests.map(mapNumberRequestDto) },
            request,
            env
          );
        }

        const cancelMatch = path.match(/^\/api\/requests\/([^/]+)\/cancel$/);
        if (method === "POST" && cancelMatch) {
          const requestId = decodeURIComponent(cancelMatch[1]);
          if (!isValidDocId(requestId)) {
            return jsonResponse(400, { error: "requestId tidak valid." }, request, env);
          }
          const upd = await env.DB
            .prepare(
              `UPDATE number_requests
               SET status = 'CANCELLED',
                   status_note = 'Dibatalkan oleh pemilik akun.',
                   updated_at = ?
               WHERE user_id = ? AND id = ? AND status = 'PENDING_PROVIDER'`
            )
            .bind(nowMs, uid, requestId)
            .run();
          if (upd.meta.changes === 0) {
            return jsonResponse(
              404,
              { error: "Permintaan tidak ditemukan atau tidak dapat dibatalkan." },
              request,
              env
            );
          }
          await appendPrivacyLog(
            env.DB,
            uid,
            "REQUEST_CANCELLED",
            "Permintaan nomor virtual dibatalkan oleh pengguna.",
            nowMs
          );
          return jsonResponse(200, { ok: true, requestId, status: "CANCELLED" }, request, env);
        }

        if (method === "GET" && path === "/api/messages") {
          const messages = await listSmsMessages(env.DB, uid);
          return jsonResponse(
            200,
            { messages: messages.map(mapSmsMessageDto) },
            request,
            env
          );
        }

        if (method === "DELETE" && path === "/api/messages/archived") {
          const del = await env.DB
            .prepare(`DELETE FROM sms_messages WHERE user_id = ? AND archived = 1`)
            .bind(uid)
            .run();
          if (del.meta.changes > 0) {
            await appendPrivacyLog(
              env.DB,
              uid,
              "HISTORY_CLEARED",
              `${del.meta.changes} riwayat SMS terarsip dihapus permanen.`,
              nowMs
            );
          }
          return jsonResponse(200, { ok: true, deleted: del.meta.changes }, request, env);
        }

        const msgFlagsMatch = path.match(/^\/api\/messages\/([^/]+)\/flags$/);
        if (method === "PATCH" && msgFlagsMatch) {
          const messageId = decodeURIComponent(msgFlagsMatch[1]);
          if (!isValidDocId(messageId)) {
            return jsonResponse(400, { error: "messageId tidak valid." }, request, env);
          }
          const bodyRes = await readBoundedJson(request, LIMITS.API_MAX_RAW_BYTES);
          if (!bodyRes.ok) {
            return jsonResponse(bodyRes.status, { error: bodyRes.message }, request, env);
          }
          if (
            !isPlainObject(bodyRes.data) ||
            typeof bodyRes.data.read !== "boolean" ||
            typeof bodyRes.data.archived !== "boolean" ||
            typeof bodyRes.data.pinned !== "boolean"
          ) {
            return jsonResponse(
              400,
              { error: "read, archived, dan pinned wajib berupa boolean." },
              request,
              env
            );
          }
          const upd = await env.DB
            .prepare(
              `UPDATE sms_messages
               SET read = ?, archived = ?, pinned = ?, updated_at = ?
               WHERE user_id = ? AND id = ?`
            )
            .bind(
              bodyRes.data.read ? 1 : 0,
              bodyRes.data.archived ? 1 : 0,
              bodyRes.data.pinned ? 1 : 0,
              nowMs,
              uid,
              messageId
            )
            .run();
          if (upd.meta.changes === 0) {
            return jsonResponse(404, { error: "Pesan SMS tidak ditemukan." }, request, env);
          }
          return jsonResponse(200, { ok: true, messageId }, request, env);
        }

        const msgDeleteMatch = path.match(/^\/api\/messages\/([^/]+)$/);
        if (method === "DELETE" && msgDeleteMatch) {
          const messageId = decodeURIComponent(msgDeleteMatch[1]);
          if (!isValidDocId(messageId)) {
            return jsonResponse(400, { error: "messageId tidak valid." }, request, env);
          }
          const del = await env.DB
            .prepare(`DELETE FROM sms_messages WHERE user_id = ? AND id = ?`)
            .bind(uid, messageId)
            .run();
          if (del.meta.changes === 0) {
            return jsonResponse(404, { error: "Pesan SMS tidak ditemukan." }, request, env);
          }
          await appendPrivacyLog(
            env.DB,
            uid,
            "SMS_DELETED",
            "Satu pesan SMS dihapus permanen dari akun.",
            nowMs
          );
          return jsonResponse(200, { ok: true, messageId }, request, env);
        }

        if (method === "GET" && path === "/api/privacy-logs") {
          const logs = await listPrivacyLogs(env.DB, uid);
          return jsonResponse(
            200,
            { privacyLogs: logs.map(mapPrivacyLogDto) },
            request,
            env
          );
        }

        if (method === "POST" && path === "/api/privacy-logs") {
          const bodyRes = await readBoundedJson(request, LIMITS.API_MAX_RAW_BYTES);
          if (!bodyRes.ok) {
            return jsonResponse(bodyRes.status, { error: bodyRes.message }, request, env);
          }
          const parsed = validateClientAuditEventInput(bodyRes.data);
          if (!parsed.ok) {
            return jsonResponse(400, { error: parsed.message }, request, env);
          }
          const row = await appendPrivacyLog(
            env.DB,
            uid,
            parsed.value.eventType,
            parsed.value.summary,
            nowMs
          );
          return jsonResponse(201, { privacyLog: mapPrivacyLogDto(row) }, request, env);
        }

        if (method === "DELETE" && path === "/api/privacy-logs") {
          const del = await env.DB
            .prepare(`DELETE FROM privacy_audit_logs WHERE user_id = ?`)
            .bind(uid)
            .run();
          return jsonResponse(200, { ok: true, deleted: del.meta.changes }, request, env);
        }

        return jsonResponse(404, { error: "Endpoint tidak ditemukan." }, request, env);
      } catch (err) {
        console.error("Unhandled Worker error", {
          path,
          errorName: err instanceof Error ? err.name : "UnknownError",
        });
        return jsonResponse(
          500,
          { error: "Terjadi kesalahan internal pada server Worker." },
          request,
          env
        );
      }
    },
  };
}

const workerApp = createWorkerApp();

export default workerApp;
