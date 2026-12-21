import { setGlobalOptions } from "firebase-functions/v2";
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { defineSecret, defineString } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import {
  FieldValue,
  Timestamp,
  getFirestore,
  type Firestore,
} from "firebase-admin/firestore";
import {
  PROVIDER_NOT_CONFIGURED_REASON,
  createDefaultProviderRegistry,
  meetsStrictFreePermanentRequirements,
} from "./adapters";
import type {
  NumberRegistryDocument,
  NumberRequestDocument,
  ProvisionOutcome,
  VirtualNumberDocument,
  WhatsappSupportStatus,
} from "./types";
import {
  LIMITS,
  buildMessageDocId,
  buildNumberRegistryDocId,
  buildWebhookEventDocId,
  evaluateRateLimit,
  extractOtpCode,
  isExpiredMillis,
  isJsonContentType,
  isProcessingLockStale,
  isValidDocId,
  isValidProviderReferenceId,
  normalizeIndonesianE164,
  timingSafeTokenEqual,
  validateNumberRequestInput,
  validateSmsWebhookPayload,
} from "./validation";

initializeApp();

// Wajib konsisten dengan default region Firebase.functions di aplikasi Android (us-central1).
export const FUNCTIONS_REGION = "us-central1";
setGlobalOptions({
  region: FUNCTIONS_REGION,
  maxInstances: 10,
});

const DATABASE_ID = defineString("FIRESTORE_DATABASE_ID", {
  default: "ai-studio-android-privaten-75e26084-af96-439c-b98d-8c66a1729f1c",
});
const ACTIVE_PROVIDER_ADAPTER = defineString("PROVIDER_ADAPTER", {
  default: "none_configured",
});

// Seluruh kredensial wajib disimpan di Firebase Secret Manager (tidak pernah di client APK atau Firestore).
const PROVIDER_API_KEY = defineSecret("PROVIDER_API_KEY");
const PROVIDER_API_SECRET = defineSecret("PROVIDER_API_SECRET");
const PROVIDER_WEBHOOK_TOKEN = defineSecret("PROVIDER_WEBHOOK_TOKEN");

const providerRegistry = createDefaultProviderRegistry();

function getDb(): Firestore {
  return getFirestore(DATABASE_ID.value());
}

/**
 * Mengambil nilai secret secara aman tanpa membocorkan error konfigurasi mentah atau nilai secret ke log.
 */
function readSecretSafe(secret: ReturnType<typeof defineSecret>): string {
  try {
    return secret.value().trim();
  } catch {
    return "";
  }
}

/**
 * Menerapkan rate limit berbasis transaksi Firestore per UID:
 * - Jeda minimum (cooldown) antar permintaan nomor
 * - Kuota maksimum permintaan dalam jendela waktu bergulir
 */
async function enforceRequestRateLimit(db: Firestore, uid: string): Promise<void> {
  const rateRef = db.collection("rateLimits").doc(`number_req_${uid}`);
  const nowMs = Date.now();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(rateRef);
    const data = snap.exists ? snap.data() : undefined;

    const decision = evaluateRateLimit({
      nowMs,
      lastRequestMs: typeof data?.lastRequestMs === "number" ? data.lastRequestMs : 0,
      windowStartMs: typeof data?.windowStartMs === "number" ? data.windowStartMs : nowMs,
      currentCount: typeof data?.count === "number" ? data.count : 0,
    });

    if (!decision.allowed) {
      throw new HttpsError("resource-exhausted", decision.message, {
        reason: decision.reason,
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }

    tx.set(rateRef, {
      userId: uid,
      windowStartMs: decision.nextWindowStartMs,
      lastRequestMs: decision.nextLastRequestMs,
      count: decision.nextCount,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
}

/**
 * Endpoint callable untuk memproses permintaan nomor virtual Indonesia (+62).
 *
 * Jaminan keamanan & konsistensi:
 * 1. Autentikasi Firebase Auth wajib.
 * 2. Idempotent berdasarkan requestId (transaksi atomik + kunci PROCESSING).
 * 3. Pemulihan otomatis PROCESSING yang macet/stale & rekonsiliasi nomor yang sudah teralokasi
 *    sehingga retry tidak menyebabkan alokasi ganda atau dokumen terkunci selamanya.
 * 4. Rate limiting per UID berbasis transaksi Firestore.
 * 5. Tidak pernah mengklaim nomor tersedia sebelum provider resmi benar-benar mengalokasikannya.
 * 6. Mengembalikan PROVIDER_NOT_CONFIGURED jika belum ada provider resmi terkonfigurasi.
 * 7. Tidak pernah mengklaim kompatibilitas WhatsApp tanpa bukti resmi dari provider.
 */
export const requestIndonesianNumber = onCall(
  {
    region: FUNCTIONS_REGION,
    secrets: [PROVIDER_API_KEY, PROVIDER_API_SECRET],
    invoker: "public",
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid || !isValidDocId(uid)) {
      throw new HttpsError("unauthenticated", "Login wajib dilakukan terlebih dahulu.");
    }

    const parsed = validateNumberRequestInput(
      request.data,
      ACTIVE_PROVIDER_ADAPTER.value()
    );
    if (!parsed.ok) {
      throw new HttpsError("invalid-argument", parsed.message);
    }

    const { requestId, preferredType, purpose, providerKey } = parsed.value;
    const db = getDb();
    const reqRef = db
      .collection("users")
      .doc(uid)
      .collection("numberRequests")
      .doc(requestId);
    const numRef = db
      .collection("users")
      .doc(uid)
      .collection("virtualNumbers")
      .doc(`num_${requestId}`);

    const nowMs = Date.now();

    // Fase 1: Cek idempotency + rekonsiliasi + deteksi PROCESSING stale sebelum rate limit.
    const initialCheck = await db.runTransaction(async (tx) => {
      const [reqSnap, numSnap] = await Promise.all([tx.get(reqRef), tx.get(numRef)]);

      if (numSnap.exists) {
        const numData = numSnap.data() ?? {};
        if (numData.userId !== uid) {
          throw new HttpsError("permission-denied", "Kepemilikan nomor tidak sesuai.");
        }
        if (reqSnap.exists) {
          const reqData = reqSnap.data() ?? {};
          if (reqData.status !== "FULFILLED") {
            tx.update(reqRef, {
              status: "FULFILLED",
              allocatedNumberId: numRef.id,
              statusNote: "Rekonsiliasi otomatis: nomor resmi sudah teralokasi sebelumnya.",
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
        return {
          kind: "RECONCILED_FULFILLED" as const,
          status: "FULFILLED" as const,
          statusNote: "Nomor resmi sudah teralokasi sebelumnya untuk requestId ini.",
          numberId: numRef.id,
        };
      }

      if (!reqSnap.exists) {
        return { kind: "NEW" as const };
      }

      const existing = reqSnap.data() as Partial<NumberRequestDocument>;
      if (existing.userId !== uid) {
        throw new HttpsError("permission-denied", "Akses permintaan ditolak.");
      }

      const currentStatus = String(existing.status ?? "PENDING_PROVIDER");
      if (
        currentStatus === "FULFILLED" ||
        currentStatus === "PROVIDER_NOT_CONFIGURED" ||
        currentStatus === "UNAVAILABLE" ||
        currentStatus === "CANCELLED"
      ) {
        return {
          kind: "TERMINAL" as const,
          status: currentStatus,
          statusNote:
            typeof existing.statusNote === "string" ? existing.statusNote : null,
          numberId:
            typeof existing.allocatedNumberId === "string"
              ? existing.allocatedNumberId
              : null,
        };
      }

      if (currentStatus === "PROCESSING") {
        const stale = isProcessingLockStale(existing.processingStartedAtMs, nowMs);
        if (!stale) {
          return {
            kind: "IN_FLIGHT" as const,
            status: "PROCESSING" as const,
            statusNote:
              typeof existing.statusNote === "string"
                ? existing.statusNote
                : "Permintaan masih diproses oleh server.",
            numberId: null,
          };
        }

        const attempts =
          typeof existing.processingAttempt === "number"
            ? existing.processingAttempt
            : 1;
        if (attempts >= LIMITS.MAX_PROCESSING_ATTEMPTS) {
          const exhaustedNote =
            "Pemulihan dihentikan setelah beberapa percobaan gagal. Silakan ajukan requestId baru.";
          tx.update(reqRef, {
            status: "UNAVAILABLE",
            statusNote: exhaustedNote,
            lastError: "PROCESSING_TIMEOUT_EXHAUSTED",
            updatedAt: FieldValue.serverTimestamp(),
          });
          return {
            kind: "TERMINAL" as const,
            status: "UNAVAILABLE" as const,
            statusNote: exhaustedNote,
            numberId: null,
          };
        }

        return { kind: "STALE_RETRY" as const };
      }

      return { kind: "PENDING_EXISTING" as const };
    });

    if (
      initialCheck.kind === "RECONCILED_FULFILLED" ||
      initialCheck.kind === "TERMINAL" ||
      initialCheck.kind === "IN_FLIGHT"
    ) {
      return {
        requestId,
        status: initialCheck.status,
        idempotentReplay: true,
        statusNote: initialCheck.statusNote,
        numberId: initialCheck.numberId,
      };
    }

    // Fase 2: Terapkan rate limit hanya untuk eksekusi permintaan baru/pending/pemulihan stale.
    await enforceRequestRateLimit(db, uid);

    // Fase 3: Kunci status ke PROCESSING secara atomik (atau buat dokumen baru dengan aman).
    const lockResult = await db.runTransaction(async (tx) => {
      const [reqSnap, numSnap] = await Promise.all([tx.get(reqRef), tx.get(numRef)]);
      const now = FieldValue.serverTimestamp();
      const lockNowMs = Date.now();

      if (numSnap.exists) {
        const numData = numSnap.data() ?? {};
        if (numData.userId !== uid) {
          throw new HttpsError("permission-denied", "Kepemilikan nomor tidak sesuai.");
        }
        return {
          locked: false as const,
          status: "FULFILLED" as const,
          statusNote: "Nomor resmi sudah teralokasi sebelumnya.",
          numberId: numRef.id,
        };
      }

      if (reqSnap.exists) {
        const existing = reqSnap.data() as Partial<NumberRequestDocument>;
        if (existing.userId !== uid) {
          throw new HttpsError("permission-denied", "Akses permintaan ditolak.");
        }
        const currentStatus = String(existing.status ?? "PENDING_PROVIDER");
        const canAcquirePending = currentStatus === "PENDING_PROVIDER";
        const prevAttempts =
          typeof existing.processingAttempt === "number"
            ? existing.processingAttempt
            : 0;
        const canRecoverStale =
          currentStatus === "PROCESSING" &&
          isProcessingLockStale(existing.processingStartedAtMs, lockNowMs) &&
          prevAttempts < LIMITS.MAX_PROCESSING_ATTEMPTS;

        if (!canAcquirePending && !canRecoverStale) {
          return {
            locked: false as const,
            status: currentStatus,
            statusNote:
              typeof existing.statusNote === "string" ? existing.statusNote : null,
            numberId:
              typeof existing.allocatedNumberId === "string"
                ? existing.allocatedNumberId
                : null,
          };
        }

        tx.update(reqRef, {
          status: "PROCESSING",
          statusNote: canRecoverStale
            ? "Memulihkan permintaan sebelumnya yang tertunda."
            : "Memeriksa kelayakan dan ketersediaan provider resmi.",
          processingStartedAtMs: lockNowMs,
          processingAttempt: prevAttempts + 1,
          updatedAt: now,
        });
        return { locked: true as const };
      }

      const newReq: NumberRequestDocument = {
        userId: uid,
        countryCode: "+62",
        preferredType,
        purpose,
        providerKey,
        status: "PROCESSING",
        statusNote: "Permintaan dibuat aman dan sedang memeriksa provider resmi.",
        processingStartedAtMs: lockNowMs,
        processingAttempt: 1,
        createdAt: now,
        updatedAt: now,
      };
      tx.set(reqRef, newReq);
      return { locked: true as const };
    });

    if (!lockResult.locked) {
      return {
        requestId,
        status: lockResult.status,
        idempotentReplay: true,
        statusNote: lockResult.statusNote,
        numberId: lockResult.numberId,
      };
    }

    // Fase 4: Validasi kapabilitas adapter secara jujur sebelum memanggil API eksternal.
    const adapter = providerRegistry.resolve(providerKey);
    const caps = adapter.capabilities;

    if (!caps.configured || !caps.supportsIndonesiaE164 || !caps.supportsInboundSms) {
      const note =
        preferredType === "PERMANENT_FREE"
          ? PROVIDER_NOT_CONFIGURED_REASON
          : `PROVIDER_NOT_CONFIGURED: Provider (${caps.key}) belum dikonfigurasi untuk alokasi +62 dengan SMS masuk.`;
      const safeNote = note.slice(0, LIMITS.STATUS_NOTE_MAX);
      await reqRef.update({
        status: "PROVIDER_NOT_CONFIGURED",
        statusNote: safeNote,
        providerKey: caps.key,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        requestId,
        status: "PROVIDER_NOT_CONFIGURED",
        idempotentReplay: false,
        statusNote: safeNote,
        whatsappSupportStatus: "UNVERIFIED" as WhatsappSupportStatus,
      };
    }

    if (
      preferredType === "PERMANENT_FREE" &&
      !meetsStrictFreePermanentRequirements(caps)
    ) {
      const note =
        "Provider terkonfigurasi tidak memenuhi syarat gratis, permanen, eksklusif, dan mendukung SMS masuk secara bersamaan.";
      await reqRef.update({
        status: "UNAVAILABLE",
        statusNote: note,
        providerKey: caps.key,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        requestId,
        status: "UNAVAILABLE",
        idempotentReplay: false,
        statusNote: note,
        whatsappSupportStatus: "UNVERIFIED" as WhatsappSupportStatus,
      };
    }

    // Fase 5: Panggil adapter provider resmi menggunakan kredensial Secret Manager.
    let outcome: ProvisionOutcome;
    try {
      outcome = await adapter.provisionIndonesianNumber({
        userId: uid,
        requestId,
        preferredType,
        purpose,
        apiKey: readSecretSafe(PROVIDER_API_KEY),
        apiSecret: readSecretSafe(PROVIDER_API_SECRET),
      });
    } catch (err) {
      console.error("Gagal memanggil adapter provider", {
        requestId,
        providerKey: caps.key,
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      const note = "Gagal menghubungi provider resmi. Tidak ada nomor dialokasikan.";
      await reqRef.update({
        status: "UNAVAILABLE",
        statusNote: note,
        lastError: "PROVIDER_CALL_FAILED",
        updatedAt: FieldValue.serverTimestamp(),
      });
      throw new HttpsError("unavailable", note);
    }

    // Jangan mengklaim nomor tersedia jika provider tidak benar-benar mengalokasikannya.
    if (!outcome.allocated) {
      const safeReason = outcome.reason.slice(0, LIMITS.STATUS_NOTE_MAX);
      await reqRef.update({
        status: outcome.status,
        statusNote: safeReason,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        requestId,
        status: outcome.status,
        idempotentReplay: false,
        statusNote: safeReason,
      };
    }

    const normalizedE164 = normalizeIndonesianE164(outcome.e164Number);
    if (
      !normalizedE164 ||
      !outcome.exclusive ||
      !outcome.inboundSmsSupported ||
      !isValidProviderReferenceId(outcome.providerReferenceId)
    ) {
      const note =
        "Alokasi ditolak: nomor dari provider tidak lolos validasi E.164 Indonesia (+62), eksklusivitas, dukungan SMS masuk, atau ID referensi.";
      await reqRef.update({
        status: "UNAVAILABLE",
        statusNote: note,
        lastError: "PROVIDER_OUTCOME_INVALID",
        updatedAt: FieldValue.serverTimestamp(),
      });
      throw new HttpsError("failed-precondition", note);
    }

    // Kompatibilitas WhatsApp hanya boleh true bila ada bukti resmi terverifikasi dari provider.
    const whatsappEvidenceRef =
      typeof outcome.whatsappEvidenceReference === "string" &&
      outcome.whatsappEvidenceReference.trim().length > 0
        ? outcome.whatsappEvidenceReference.trim().slice(0, LIMITS.STATUS_NOTE_MAX)
        : undefined;
    const whatsappVerified =
      outcome.whatsappOfficialEvidenceVerified === true && Boolean(whatsappEvidenceRef);
    const whatsappSupportStatus: WhatsappSupportStatus = whatsappVerified
      ? "OFFICIAL_VERIFIED"
      : "UNVERIFIED";

    // Fase 6: Simpan nomor, registry kepemilikan, dan status FULFILLED secara atomik.
    const registryDocId = buildNumberRegistryDocId(normalizedE164);
    const registryRef = db.collection("numberRegistry").doc(registryDocId);

    try {
      await db.runTransaction(async (tx) => {
        const [existingRegistry, existingNum] = await Promise.all([
          tx.get(registryRef),
          tx.get(numRef),
        ]);
        if (existingRegistry.exists) {
          throw new HttpsError(
            "already-exists",
            "Nomor ini sudah terdaftar di registry akun lain dan tidak dapat dialokasikan ganda."
          );
        }
        if (existingNum.exists) {
          throw new HttpsError(
            "already-exists",
            "Permintaan ini sudah memiliki nomor yang dialokasikan."
          );
        }

        const now = FieldValue.serverTimestamp();
        const virtualNumberDoc: VirtualNumberDocument = {
          userId: uid,
          e164Number: normalizedE164,
          providerKey: caps.key,
          providerName: outcome.providerName.slice(0, LIMITS.LABEL_MAX),
          numberType: outcome.numberType,
          status: "ACTIVE",
          exclusive: true,
          inboundSmsSupported: true,
          whatsappEligible: whatsappVerified,
          whatsappSupportStatus,
          ...(whatsappEvidenceRef
            ? { whatsappEvidenceReference: whatsappEvidenceRef }
            : {}),
          label: "Nomor Privat +62",
          ...(outcome.expiresAt ? { expiresAt: outcome.expiresAt } : {}),
          createdAt: now,
          updatedAt: now,
        };
        tx.set(numRef, virtualNumberDoc);

        const registryDoc: NumberRegistryDocument = {
          userId: uid,
          virtualNumberId: numRef.id,
          e164Number: normalizedE164,
          providerKey: caps.key,
          providerName: outcome.providerName.slice(0, LIMITS.LABEL_MAX),
          status: "ACTIVE",
          exclusive: true,
          inboundSmsSupported: true,
          whatsappEligible: whatsappVerified,
          whatsappSupportStatus,
          createdAt: now,
          updatedAt: now,
        };
        tx.set(registryRef, registryDoc);

        tx.update(reqRef, {
          status: "FULFILLED",
          allocatedNumberId: numRef.id,
          statusNote: `Nomor resmi dialokasikan oleh ${outcome.providerName}.`.slice(
            0,
            LIMITS.STATUS_NOTE_MAX
          ),
          updatedAt: now,
        });
      });
    } catch (err) {
      const safeErrorCode =
        err instanceof HttpsError ? err.code : "ALLOCATION_PERSIST_FAILED";
      const safeNote =
        err instanceof HttpsError
          ? err.message.slice(0, LIMITS.STATUS_NOTE_MAX)
          : "Gagal menyimpan hasil alokasi nomor secara atomik.";
      await reqRef
        .update({
          status: "UNAVAILABLE",
          statusNote: safeNote,
          lastError: safeErrorCode,
          updatedAt: FieldValue.serverTimestamp(),
        })
        .catch(() => {
          // Biarkan stale-lock recovery menangani jika update gagal.
        });
      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError("internal", safeNote);
    }

    return {
      requestId,
      status: "FULFILLED",
      idempotentReplay: false,
      numberId: numRef.id,
      whatsappEligible: whatsappVerified,
      whatsappSupportStatus,
    };
  }
);

/**
 * Webhook penerima SMS masuk resmi dari penyedia backend.
 *
 * Jaminan keamanan:
 * 1. Hanya menerima POST dengan Content-Type application/json.
 * 2. Verifikasi token Secret Manager dengan perbandingan timing-safe sebelum akses Firestore.
 * 3. Validasi ukuran payload, panjang sender/body, providerMessageId, dan E.164 Indonesia (+62).
 * 4. Kepemilikan nomor diverifikasi MURNI dari Firestore (numberRegistry + virtualNumbers),
 *    tidak pernah mempercayai userId, virtualNumberId, atau OTP dari payload webhook.
 * 5. Pencegahan duplikat atomik menggunakan ledger webhookEvents berbasis providerMessageId.
 * 6. Memastikan nomor berstatus ACTIVE, belum kedaluwarsa, eksklusif, dan mendukung SMS masuk.
 */
export const receiveProviderSmsWebhook = onRequest(
  {
    region: FUNCTIONS_REGION,
    secrets: [PROVIDER_WEBHOOK_TOKEN],
    invoker: "public",
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    const expectedToken = readSecretSafe(PROVIDER_WEBHOOK_TOKEN);
    const suppliedToken = String(req.header("x-provider-token") ?? "").trim();
    if (!expectedToken || !timingSafeTokenEqual(expectedToken, suppliedToken)) {
      res.status(401).json({ error: "Unauthorized webhook signature" });
      return;
    }

    if (!isJsonContentType(req.header("content-type"))) {
      res.status(415).json({ error: "Content-Type wajib application/json." });
      return;
    }

    const rawByteLength = req.rawBody
      ? req.rawBody.byteLength
      : Buffer.byteLength(JSON.stringify(req.body ?? {}), "utf8");
    const parsed = validateSmsWebhookPayload(req.body, rawByteLength);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.message });
      return;
    }

    const {
      providerKey,
      providerMessageId,
      recipientNumber,
      sender,
      body,
      receivedAtIso,
    } = parsed.value;

    const db = getDb();
    const registryRef = db
      .collection("numberRegistry")
      .doc(buildNumberRegistryDocId(recipientNumber));
    const eventRef = db
      .collection("webhookEvents")
      .doc(buildWebhookEventDocId(providerKey, providerMessageId));
    const messageDocId = buildMessageDocId(providerKey, providerMessageId);

    try {
      const outcome = await db.runTransaction(async (tx) => {
        // 1. Cek idempotency / duplikasi webhook lebih dulu.
        const eventSnap = await tx.get(eventRef);
        if (eventSnap.exists) {
          return { kind: "DUPLICATE" as const };
        }

        // 2. Verifikasi kepemilikan nomor MURNI dari registry Firestore (abaikan userId dari payload).
        const registrySnap = await tx.get(registryRef);
        if (!registrySnap.exists) {
          return { kind: "NUMBER_NOT_FOUND" as const };
        }

        const registry = registrySnap.data() as Partial<NumberRegistryDocument>;
        const ownerUid = typeof registry.userId === "string" ? registry.userId : "";
        const virtualNumberId =
          typeof registry.virtualNumberId === "string" ? registry.virtualNumberId : "";

        if (!isValidDocId(ownerUid) || !isValidDocId(virtualNumberId)) {
          return { kind: "OWNERSHIP_INVALID" as const };
        }
        if (registry.status !== "ACTIVE") {
          return { kind: "NUMBER_INACTIVE" as const };
        }
        if (registry.exclusive !== true || registry.inboundSmsSupported === false) {
          return { kind: "OWNERSHIP_INVALID" as const };
        }
        // Ketat: providerKey wajib ada dan cocok persis (tanpa falsy bypass).
        if (registry.providerKey !== providerKey) {
          return { kind: "PROVIDER_MISMATCH" as const };
        }

        // 3. Cross-check dokumen VirtualNumber milik ownerUid agar sinkron dan belum kedaluwarsa.
        const numberRef = db
          .collection("users")
          .doc(ownerUid)
          .collection("virtualNumbers")
          .doc(virtualNumberId);
        const numberSnap = await tx.get(numberRef);
        if (!numberSnap.exists) {
          return { kind: "OWNERSHIP_INVALID" as const };
        }

        const numberData = numberSnap.data() as Partial<VirtualNumberDocument>;
        const expiresAtMs =
          numberData.expiresAt && typeof numberData.expiresAt.toMillis === "function"
            ? numberData.expiresAt.toMillis()
            : null;

        if (
          numberData.userId !== ownerUid ||
          numberData.e164Number !== recipientNumber ||
          numberData.exclusive !== true ||
          numberData.inboundSmsSupported === false
        ) {
          return { kind: "OWNERSHIP_INVALID" as const };
        }
        if (numberData.status !== "ACTIVE" || isExpiredMillis(expiresAtMs)) {
          return { kind: "NUMBER_INACTIVE" as const };
        }

        // 4. Pastikan dokumen pesan belum pernah ditulis sebelumnya.
        const msgRef = db
          .collection("users")
          .doc(ownerUid)
          .collection("messages")
          .doc(messageDocId);
        const existingMsgSnap = await tx.get(msgRef);
        if (existingMsgSnap.exists) {
          return { kind: "DUPLICATE" as const };
        }

        // 5. Ekstraksi OTP hanya dilakukan setelah seluruh verifikasi kepemilikan sukses.
        const detectedOtp = extractOtpCode(body);
        const now = FieldValue.serverTimestamp();
        const receivedAtTs = receivedAtIso
          ? Timestamp.fromDate(new Date(receivedAtIso))
          : now;

        tx.set(msgRef, {
          userId: ownerUid,
          virtualNumberId,
          recipientNumber,
          sender,
          body,
          ...(detectedOtp ? { detectedOtp } : {}),
          hasOtp: detectedOtp !== null,
          read: false,
          archived: false,
          pinned: false,
          providerMessageId,
          receivedAt: receivedAtTs,
          createdAt: now,
          updatedAt: now,
        });

        // Catat event webhook sebagai tanda sudah diproses (tanpa menyimpan isi SMS/OTP di ledger global).
        tx.set(eventRef, {
          providerKey,
          providerMessageId,
          messageDocId,
          processedAt: now,
        });

        return {
          kind: "STORED" as const,
          hasOtp: detectedOtp !== null,
          messageId: messageDocId,
        };
      });

      switch (outcome.kind) {
        case "DUPLICATE":
          res.status(200).json({ ok: true, duplicate: true });
          return;
        case "NUMBER_NOT_FOUND":
          res.status(404).json({ error: "Nomor tujuan tidak terdaftar di sistem." });
          return;
        case "NUMBER_INACTIVE":
          res.status(409).json({ error: "Nomor tujuan tidak aktif atau kedaluwarsa." });
          return;
        case "PROVIDER_MISMATCH":
          res.status(403).json({ error: "Provider tidak sesuai dengan kepemilikan nomor." });
          return;
        case "OWNERSHIP_INVALID":
          res.status(403).json({ error: "Verifikasi kepemilikan nomor gagal." });
          return;
        case "STORED":
          res.status(201).json({
            ok: true,
            duplicate: false,
            messageId: outcome.messageId,
            hasOtp: outcome.hasOtp,
          });
          return;
      }
    } catch (err) {
      console.error("Gagal memproses webhook SMS masuk", {
        providerKey,
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      res.status(500).json({ error: "Terjadi kesalahan internal saat memproses SMS." });
    }
  }
);
