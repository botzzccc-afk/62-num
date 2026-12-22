import {
  ProviderAdapterRegistry,
  isEligibleForFreeExternalSmsReplacement,
} from "./adapters";
import { appendPrivacyLog, appendUserNotification } from "./db";
import type {
  Env,
  NumberProviderAdapter,
  NumberReplacementJobRow,
  ProvisionOutcome,
  ReplacementReason,
  VirtualNumberRow,
  WhatsappSupportStatus,
} from "./types";
import {
  LIMITS,
  buildAllocatedNumberId,
  buildRandomId,
  isProcessingLockStale,
  isValidProviderReferenceId,
  normalizeIndonesianE164,
} from "./validation";
import { VOIPBIN_PROVIDER_KEY } from "./voipbinAdapter";

export interface ReplacementSweepSummary {
  scannedExpiring: number;
  queuedJobs: number;
  recoveredStaleLocks: number;
  processedJobs: number;
  replacedCount: number;
  pendingCount: number;
  failedCount: number;
}

export function isUniqueConstraintErr(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(msg);
}

export function parseReplacementLeadTimeMs(env: Env): number {
  const raw = Number((env.REPLACEMENT_LEAD_TIME_HOURS ?? "").trim());
  const hours =
    Number.isFinite(raw) && raw >= 1 && raw <= 168
      ? raw
      : LIMITS.REPLACEMENT_DEFAULT_LEAD_TIME_HOURS;
  return Math.floor(hours * 60 * 60 * 1000);
}

export function computeNextRetryAtMs(attempts: number, nowMs: number): number {
  const schedule = LIMITS.REPLACEMENT_BACKOFF_MINUTES;
  const idx = Math.max(0, Math.min(attempts - 1, schedule.length - 1));
  return nowMs + schedule[idx] * 60 * 1000;
}

export interface ProviderSelectionResult {
  adapter: NumberProviderAdapter | null;
  reason: string;
}

/**
 * Memilih provider pengganti berdasarkan aturan ketat:
 * - GRATIS ONLY (`costModel === "FREE"` dan `supportsFree === true`). Tidak pernah membeli layanan berbayar.
 * - Mendukung nomor eksklusif/khusus, SMS eksternal jaringan seluler/PSTN, webhook SMS masuk, dan format +62.
 * - VoIPBIN virtual (+899) secara otomatis DITOLAK untuk penggantian nomor SMS seluler biasa.
 */
export function selectFreeExternalSmsProvider(
  registry: ProviderAdapterRegistry,
  env: Env,
  preferredKey?: string | null
): ProviderSelectionResult {
  const hasVoipbinKey = Boolean((env.VOIPBIN_ACCESS_KEY ?? "").trim());
  const candidates: Array<{
    adapter: NumberProviderAdapter;
    score: number;
    reason: string;
  }> = [];
  const rejections: string[] = [];

  for (const adapter of registry.listAdapters()) {
    const rawCaps = adapter.capabilities;
    const effectiveCaps =
      rawCaps.key === VOIPBIN_PROVIDER_KEY
        ? { ...rawCaps, configured: hasVoipbinKey }
        : rawCaps;

    const evalRes = isEligibleForFreeExternalSmsReplacement(effectiveCaps);
    if (!evalRes.eligible) {
      rejections.push(evalRes.reason);
      continue;
    }

    let score = evalRes.priorityScore;
    if (preferredKey && effectiveCaps.key === preferredKey.trim().toLowerCase()) {
      score += 5;
    }
    candidates.push({ adapter, score, reason: evalRes.reason });
  }

  if (candidates.length === 0) {
    return {
      adapter: null,
      reason:
        "Tidak ada provider gratis dengan dukungan SMS seluler/PSTN (+62) dan webhook yang aktif saat ini. Tidak ada pembelian berbayar dilakukan; pergantian ditunda untuk dicoba kembali sesuai jadwal.",
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  return {
    adapter: candidates[0].adapter,
    reason: candidates[0].reason,
  };
}

/**
 * Membuat antrean pergantian nomor secara aman dengan perlindungan konkurensi per UID
 * (`idx_replacement_active_user` menjamin maksimal 1 job aktif per pengguna).
 */
export async function queueReplacementJob(
  db: D1Database,
  numberRow: VirtualNumberRow,
  reason: ReplacementReason,
  nowMs: number,
  preferredProviderKey?: string | null
): Promise<{ created: boolean; job: NumberReplacementJobRow | null; note: string }> {
  const existingActive = await db
    .prepare(
      `SELECT * FROM number_replacement_jobs
       WHERE user_id = ? AND status IN ('REPLACEMENT_PENDING', 'REPLACING')
       LIMIT 1`
    )
    .bind(numberRow.user_id)
    .first<NumberReplacementJobRow>();

  if (existingActive) {
    return {
      created: false,
      job: existingActive,
      note:
        existingActive.old_number_id === numberRow.id
          ? "Pergantian untuk nomor ini sudah berada dalam antrean aktif."
          : "Pengguna sudah memiliki proses pergantian nomor aktif lain; tidak boleh berjalan bersamaan.",
    };
  }

  const jobId = await buildRandomId("rpl");
  const statusNote =
    reason === "EXPIRED"
      ? "Nomor telah kedaluwarsa. Menunggu pemeriksaan provider gratis dengan SMS seluler/PSTN."
      : reason === "EXPIRING_SOON"
        ? "Nomor mendekati masa kedaluwarsa. Menjadwalkan pencarian nomor pengganti gratis."
        : "Pengguna meminta pemeriksaan nomor pengganti gratis.";

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO number_replacement_jobs (
             id, user_id, old_number_id, new_number_id, status, reason,
             preferred_provider_key, attempts, max_attempts, next_retry_at,
             lock_started_at, last_error, status_note, old_number_released,
             notified_at, created_at, updated_at
           ) VALUES (?, ?, ?, NULL, 'REPLACEMENT_PENDING', ?, ?, 0, ?, ?, NULL, NULL, ?, 0, NULL, ?, ?)`
        )
        .bind(
          jobId,
          numberRow.user_id,
          numberRow.id,
          reason,
          preferredProviderKey ?? numberRow.provider_key,
          LIMITS.REPLACEMENT_MAX_ATTEMPTS,
          nowMs,
          statusNote,
          nowMs,
          nowMs
        ),
      db
        .prepare(
          `UPDATE virtual_numbers
           SET replacement_status = 'REPLACEMENT_PENDING',
               replacement_note = ?,
               updated_at = ?
           WHERE user_id = ? AND id = ? AND replaced_by_number_id IS NULL`
        )
        .bind(statusNote, nowMs, numberRow.user_id, numberRow.id),
    ]);
  } catch (err) {
    if (isUniqueConstraintErr(err)) {
      const winner = await db
        .prepare(
          `SELECT * FROM number_replacement_jobs
           WHERE user_id = ? AND status IN ('REPLACEMENT_PENDING', 'REPLACING')
           LIMIT 1`
        )
        .bind(numberRow.user_id)
        .first<NumberReplacementJobRow>();
      return {
        created: false,
        job: winner,
        note: "Proses pergantian lain baru saja dibuat untuk pengguna ini.",
      };
    }
    throw err;
  }

  const created = await db
    .prepare(`SELECT * FROM number_replacement_jobs WHERE id = ? LIMIT 1`)
    .bind(jobId)
    .first<NumberReplacementJobRow>();

  return {
    created: true,
    job: created,
    note: statusNote,
  };
}

/**
 * Mencatat notifikasi tertunda maksimal satu kali per job agar pengguna tidak
 * menerima spam setiap kali Cron Trigger berjalan.
 */
async function notifyPendingOnce(
  db: D1Database,
  job: NumberReplacementJobRow,
  note: string,
  nowMs: number
): Promise<void> {
  if (job.notified_at !== null) return;
  await appendUserNotification(db, {
    userId: job.user_id,
    kind: "REPLACEMENT_PENDING",
    title: "Pergantian Nomor Tertunda",
    body: note,
    relatedNumberId: job.old_number_id,
    jobId: job.id,
    nowMs,
  });
  await db
    .prepare(
      `UPDATE number_replacement_jobs SET notified_at = ?, updated_at = ? WHERE id = ? AND notified_at IS NULL`
    )
    .bind(nowMs, nowMs, job.id)
    .run();
}

async function deferJobToPending(
  db: D1Database,
  job: NumberReplacementJobRow,
  attemptNumber: number,
  errorCode: string,
  note: string,
  nowMs: number,
  notifyIfFirst: boolean
): Promise<"REPLACEMENT_PENDING" | "REPLACEMENT_FAILED"> {
  const safeNote = note.slice(0, LIMITS.STATUS_NOTE_MAX);
  const exhausted = attemptNumber >= job.max_attempts;

  if (exhausted) {
    await db.batch([
      db
        .prepare(
          `UPDATE number_replacement_jobs
           SET status = 'REPLACEMENT_FAILED',
               lock_started_at = NULL,
               next_retry_at = NULL,
               last_error = ?,
               status_note = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(errorCode, safeNote, nowMs, job.id, job.user_id),
      db
        .prepare(
          `UPDATE virtual_numbers
           SET replacement_status = 'REPLACEMENT_FAILED',
               replacement_note = ?,
               updated_at = ?
           WHERE user_id = ? AND id = ? AND replaced_by_number_id IS NULL`
        )
        .bind(safeNote, nowMs, job.user_id, job.old_number_id),
    ]);

    await appendUserNotification(db, {
      userId: job.user_id,
      kind: "REPLACEMENT_FAILED",
      title: "Pergantian Nomor Gagal",
      body: safeNote,
      relatedNumberId: job.old_number_id,
      jobId: job.id,
      nowMs,
    }).catch(() => {});

    await appendPrivacyLog(
      db,
      job.user_id,
      "REPLACEMENT_FAILED",
      `Pergantian nomor otomatis gagal setelah ${attemptNumber} percobaan.`,
      nowMs
    ).catch(() => {});

    return "REPLACEMENT_FAILED";
  }

  const nextRetryAt = computeNextRetryAtMs(attemptNumber, nowMs);
  await db.batch([
    db
      .prepare(
        `UPDATE number_replacement_jobs
         SET status = 'REPLACEMENT_PENDING',
             lock_started_at = NULL,
             next_retry_at = ?,
             last_error = ?,
             status_note = ?,
             updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(nextRetryAt, errorCode, safeNote, nowMs, job.id, job.user_id),
    db
      .prepare(
        `UPDATE virtual_numbers
         SET replacement_status = 'REPLACEMENT_PENDING',
             replacement_note = ?,
             updated_at = ?
         WHERE user_id = ? AND id = ? AND replaced_by_number_id IS NULL`
      )
      .bind(safeNote, nowMs, job.user_id, job.old_number_id),
  ]);

  if (notifyIfFirst) {
    await notifyPendingOnce(db, job, safeNote, nowMs).catch(() => {});
    if (job.notified_at === null) {
      await appendPrivacyLog(
        db,
        job.user_id,
        "REPLACEMENT_PENDING",
        "Pergantian nomor ditunda: belum ada provider gratis SMS seluler (+62) aktif.",
        nowMs
      ).catch(() => {});
    }
  }

  return "REPLACEMENT_PENDING";
}

/**
 * Mengeksekusi satu job pergantian nomor secara atomik, idempotent, dan bebas biaya.
 */
export async function executeReplacementJob(
  db: D1Database,
  jobInput: NumberReplacementJobRow,
  env: Env,
  registry: ProviderAdapterRegistry,
  nowMs: number,
  options: { bypassRetrySchedule?: boolean } = {}
): Promise<{
  status: "REPLACED" | "REPLACEMENT_PENDING" | "REPLACEMENT_FAILED" | "REPLACING" | "SKIPPED";
  newNumberId: string | null;
  note: string;
}> {
  // 1. Kunci atomik REPLACEMENT_PENDING -> REPLACING.
  const retryClause = options.bypassRetrySchedule
    ? ""
    : "AND (next_retry_at IS NULL OR next_retry_at <= ?)";
  const lockStmt = options.bypassRetrySchedule
    ? db
        .prepare(
          `UPDATE number_replacement_jobs
           SET status = 'REPLACING',
               lock_started_at = ?,
               attempts = attempts + 1,
               updated_at = ?
           WHERE id = ?
             AND user_id = ?
             AND status = 'REPLACEMENT_PENDING'`
        )
        .bind(nowMs, nowMs, jobInput.id, jobInput.user_id)
    : db
        .prepare(
          `UPDATE number_replacement_jobs
           SET status = 'REPLACING',
               lock_started_at = ?,
               attempts = attempts + 1,
               updated_at = ?
           WHERE id = ?
             AND user_id = ?
             AND status = 'REPLACEMENT_PENDING'
             ${retryClause}`
        )
        .bind(nowMs, nowMs, jobInput.id, jobInput.user_id, nowMs);

  const lockRes = await lockStmt.run();
  if (lockRes.meta.changes !== 1) {
    const current = await db
      .prepare(`SELECT status, new_number_id, status_note FROM number_replacement_jobs WHERE id = ? LIMIT 1`)
      .bind(jobInput.id)
      .first<{ status: NumberReplacementJobRow["status"]; new_number_id: string | null; status_note: string | null }>();
    return {
      status: current?.status ?? "SKIPPED",
      newNumberId: current?.new_number_id ?? null,
      note: current?.status_note ?? "Job sedang diproses atau belum jatuh tempo retry.",
    };
  }

  const job = await db
    .prepare(`SELECT * FROM number_replacement_jobs WHERE id = ? LIMIT 1`)
    .bind(jobInput.id)
    .first<NumberReplacementJobRow>();

  if (!job) {
    return { status: "SKIPPED", newNumberId: null, note: "Job tidak ditemukan." };
  }

  await db
    .prepare(
      `UPDATE virtual_numbers
       SET replacement_status = 'REPLACING',
           replacement_note = 'Sedang mencari nomor pengganti gratis eksklusif...',
           updated_at = ?
       WHERE user_id = ? AND id = ? AND replaced_by_number_id IS NULL`
    )
    .bind(nowMs, job.user_id, job.old_number_id)
    .run();

  const oldNumber = await db
    .prepare(`SELECT * FROM virtual_numbers WHERE id = ? AND user_id = ? LIMIT 1`)
    .bind(job.old_number_id, job.user_id)
    .first<VirtualNumberRow>();

  if (!oldNumber || oldNumber.replaced_by_number_id) {
    const finalStatus = oldNumber?.replaced_by_number_id ? "REPLACED" : "REPLACEMENT_FAILED";
    const note = oldNumber?.replaced_by_number_id
      ? "Nomor lama sudah digantikan sebelumnya."
      : "Nomor lama tidak ditemukan pada akun pengguna.";
    await db
      .prepare(
        `UPDATE number_replacement_jobs
         SET status = ?, new_number_id = ?, lock_started_at = NULL, status_note = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .bind(finalStatus, oldNumber?.replaced_by_number_id ?? null, note, nowMs, job.id, job.user_id)
      .run();
    return {
      status: finalStatus,
      newNumberId: oldNumber?.replaced_by_number_id ?? null,
      note,
    };
  }

  // 2. Pilih provider GRATIS yang mendukung SMS eksternal (+62) + webhook.
  //    Jangan pernah membeli nomor berbayar dan jangan memakai VoIPBIN +899 untuk SMS seluler.
  const selection = selectFreeExternalSmsProvider(
    registry,
    env,
    job.preferred_provider_key
  );
  if (!selection.adapter) {
    const status = await deferJobToPending(
      db,
      job,
      job.attempts,
      "NO_FREE_ELIGIBLE_PROVIDER",
      selection.reason,
      nowMs,
      true
    );
    return { status, newNumberId: null, note: selection.reason };
  }

  const adapter = selection.adapter;
  const caps = adapter.capabilities;

  // 3. Cek ketersediaan kuota gratis jika adapter menyediakan checkAvailability().
  const existingNumbersRes = await db
    .prepare(`SELECT e164_number FROM virtual_numbers`)
    .all<{ e164_number: string }>();
  const excludedNumbers = new Set(
    (existingNumbersRes.results ?? []).map((r) => r.e164_number)
  );

  const reqCtx = {
    userId: job.user_id,
    requestId: `replace_${job.id}`,
    preferredType: "PERMANENT_FREE" as const,
    purpose: "Auto replacement nomor +62 mendekati/mencapai kedaluwarsa",
    apiKey: (env.PROVIDER_API_KEY ?? "").trim(),
    apiSecret: (env.PROVIDER_API_SECRET ?? "").trim(),
    voipbinAccessKey: (env.VOIPBIN_ACCESS_KEY ?? "").trim(),
    voipbinBaseUrl: (env.VOIPBIN_BASE_URL ?? "").trim() || undefined,
    voipbinCallFlowId: (env.VOIPBIN_CALL_FLOW_ID ?? "").trim() || undefined,
    voipbinMessageFlowId: (env.VOIPBIN_MESSAGE_FLOW_ID ?? "").trim() || undefined,
    excludedNumbers,
  };

  if (typeof adapter.checkAvailability === "function") {
    try {
      const avail = await adapter.checkAvailability(reqCtx);
      if (avail.costModel !== "FREE") {
        const note = `Ditolak oleh aturan biaya: provider ${caps.key} melaporkan biaya ${avail.costModel}. Tidak ada transaksi dibuat.`;
        const status = await deferJobToPending(db, job, job.attempts, "PAID_BLOCKED", note, nowMs, true);
        return { status, newNumberId: null, note };
      }
      if (!avail.available || (avail.freeQuotaRemaining !== null && avail.freeQuotaRemaining <= 0)) {
        const note = `Kuota gratis provider ${caps.displayName} belum tersedia: ${avail.reason}. Pergantian dijadwalkan ulang.`;
        const status = await deferJobToPending(db, job, job.attempts, "FREE_QUOTA_EXHAUSTED", note, nowMs, true);
        return { status, newNumberId: null, note };
      }
    } catch (err) {
      console.error("Gagal cek ketersediaan provider pengganti", {
        jobId: job.id,
        providerKey: caps.key,
        errorName: err instanceof Error ? err.name : "UnknownError",
      });
      const note = "Gagal memeriksa ketersediaan provider gratis. Akan dicoba ulang otomatis.";
      const status = await deferJobToPending(db, job, job.attempts, "AVAILABILITY_CHECK_FAILED", note, nowMs, true);
      return { status, newNumberId: null, note };
    }
  }

  // 4. Alokasikan nomor baru eksklusif gratis.
  let outcome: ProvisionOutcome;
  try {
    outcome = await adapter.provisionIndonesianNumber(reqCtx);
  } catch (err) {
    console.error("Gagal memanggil provider untuk auto replacement", {
      jobId: job.id,
      providerKey: caps.key,
      errorName: err instanceof Error ? err.name : "UnknownError",
    });
    const note = "Provider gagal dihubungi saat mengganti nomor. Pergantian akan dicoba ulang sesuai jadwal.";
    const status = await deferJobToPending(db, job, job.attempts, "PROVIDER_CALL_FAILED", note, nowMs, true);
    return { status, newNumberId: null, note };
  }

  if (!outcome.allocated) {
    const errCode = outcome.quotaExhausted ? "FREE_QUOTA_EXHAUSTED" : outcome.status;
    const note = outcome.reason || "Provider belum memiliki nomor pengganti gratis yang tersedia.";
    const status = await deferJobToPending(db, job, job.attempts, errCode, note, nowMs, true);
    return { status, newNumberId: null, note };
  }

  // 5. Validasi ketat hasil alokasi sebelum commit: wajib +62, gratis, eksklusif, SMS eksternal, dan unik!
  const normalizedE164 = normalizeIndonesianE164(outcome.e164Number);
  const effectiveCostModel = outcome.costModel ?? caps.costModel;
  const effectivePstnSms = outcome.pstnSmsCapable === true || (caps.supportsExternalSms && outcome.inboundSmsSupported);

  if (
    !normalizedE164 ||
    !outcome.exclusive ||
    !outcome.inboundSmsSupported ||
    !effectivePstnSms ||
    effectiveCostModel !== "FREE" ||
    !isValidProviderReferenceId(outcome.providerReferenceId) ||
    excludedNumbers.has(normalizedE164)
  ) {
    const note =
      "Hasil alokasi pengganti ditolak karena tidak lolos syarat nomor +62 gratis, eksklusif, SMS seluler/PSTN, atau keunikan nomor.";
    const status = await deferJobToPending(db, job, job.attempts, "INVALID_PROVIDER_OUTCOME", note, nowMs, true);
    return { status, newNumberId: null, note };
  }

  const newNumberId = await buildAllocatedNumberId(job.user_id, `replace_${job.id}`);
  const whatsappEvidenceRef =
    typeof outcome.whatsappEvidenceReference === "string" &&
    outcome.whatsappEvidenceReference.trim().length > 0
      ? outcome.whatsappEvidenceReference.trim().slice(0, LIMITS.STATUS_NOTE_MAX)
      : null;
  const whatsappVerified =
    outcome.whatsappOfficialEvidenceVerified === true && Boolean(whatsappEvidenceRef);
  const whatsappSupportStatus: WhatsappSupportStatus = whatsappVerified
    ? "OFFICIAL_VERIFIED"
    : outcome.whatsappSupportStatusOverride ?? "UNVERIFIED";

  const expiresAtMs =
    outcome.expiresAtMs ??
    (caps.estimatedExpiryMs ? nowMs + caps.estimatedExpiryMs : null);
  const successNote = `Nomor lama telah digantikan otomatis dengan ${normalizedE164}. Histori SMS lama tetap terpisah dan aman.`;

  const notifId = await buildRandomId("ntf");
  const auditId = await buildRandomId("log");

  // 6. Commit atomik D1: insert nomor baru + tandai nomor lama EXPIRED/REPLACED + simpan notifikasi & log.
  //    Histori sms_messages lama TIDAK diubah/dihapus dan tetap merujuk ke oldNumber.id.
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO virtual_numbers (
             id, user_id, e164_number, provider_key, provider_name, provider_reference_id,
             number_type, status, exclusive, inbound_sms_supported,
             whatsapp_eligible, whatsapp_support_status, whatsapp_evidence_reference,
             label, cost_model, pstn_sms_capable, replacement_status, replacement_note,
             replaced_by_number_id, replaces_number_id, auto_replace_enabled,
             expires_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 1, 1, ?, ?, ?, ?, 'FREE', 1, NULL, ?, NULL, ?, 1, ?, ?, ?)`
        )
        .bind(
          newNumberId,
          job.user_id,
          normalizedE164,
          caps.key,
          outcome.providerName.slice(0, LIMITS.LABEL_MAX),
          outcome.providerReferenceId.trim(),
          outcome.numberType,
          whatsappVerified ? 1 : 0,
          whatsappSupportStatus,
          whatsappEvidenceRef,
          (outcome.labelOverride ?? "Nomor Privat +62").slice(0, LIMITS.LABEL_MAX),
          `Pengganti otomatis untuk ${oldNumber.e164_number}.`.slice(0, LIMITS.STATUS_NOTE_MAX),
          oldNumber.id,
          expiresAtMs,
          nowMs,
          nowMs
        ),
      db
        .prepare(
          `UPDATE virtual_numbers
           SET status = 'EXPIRED',
               replacement_status = 'REPLACED',
               replacement_note = ?,
               replaced_by_number_id = ?,
               updated_at = ?
           WHERE user_id = ? AND id = ?`
        )
        .bind(successNote, newNumberId, nowMs, job.user_id, oldNumber.id),
      db
        .prepare(
          `UPDATE number_replacement_jobs
           SET status = 'REPLACED',
               new_number_id = ?,
               lock_started_at = NULL,
               next_retry_at = NULL,
               last_error = NULL,
               status_note = ?,
               notified_at = ?,
               updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .bind(newNumberId, successNote, nowMs, nowMs, job.id, job.user_id),
      db
        .prepare(
          `INSERT INTO user_notifications (
             id, user_id, kind, title, body, related_number_id, job_id, read, created_at, read_at
           ) VALUES (?, ?, 'NUMBER_REPLACED', ?, ?, ?, ?, 0, ?, NULL)`
        )
        .bind(
          notifId,
          job.user_id,
          "Nomor +62 Berhasil Diganti",
          `Nomor lama ${oldNumber.e164_number} digantikan oleh ${normalizedE164}. Riwayat SMS lama tetap tersimpan terpisah.`,
          newNumberId,
          job.id,
          nowMs
        ),
      db
        .prepare(
          `INSERT INTO privacy_audit_logs (id, user_id, event_type, summary, created_at)
           VALUES (?, ?, 'NUMBER_REPLACED', ?, ?)`
        )
        .bind(
          auditId,
          job.user_id,
          `Auto-replacement berhasil: nomor lama digantikan nomor baru eksklusif (${caps.key}).`.slice(0, LIMITS.AUDIT_SUMMARY_MAX),
          nowMs
        ),
    ]);
  } catch (err) {
    const isDuplicate = isUniqueConstraintErr(err);
    const note = isDuplicate
      ? "Nomor yang dikembalikan provider sudah terdaftar pada akun lain; alokasi dibatalkan dan akan dicoba ulang."
      : "Gagal menyimpan nomor pengganti ke database secara atomik. Akan dicoba ulang otomatis.";
    const status = await deferJobToPending(
      db,
      job,
      job.attempts,
      isDuplicate ? "NUMBER_ALREADY_OWNED" : "PERSIST_FAILED",
      note,
      nowMs,
      true
    );
    return { status, newNumberId: null, note };
  }

  // 7. Lepas nomor lama hanya SETELAH nomor baru sukses ter-commit di D1.
  if (oldNumber.provider_reference_id) {
    const oldAdapter = registry.resolve(oldNumber.provider_key);
    if (
      oldAdapter.capabilities.supportsNumberRelease &&
      typeof oldAdapter.releaseNumber === "function"
    ) {
      try {
        const rel = await oldAdapter.releaseNumber({
          userId: job.user_id,
          e164Number: oldNumber.e164_number,
          providerReferenceId: oldNumber.provider_reference_id,
          apiKey: (env.PROVIDER_API_KEY ?? "").trim(),
          apiSecret: (env.PROVIDER_API_SECRET ?? "").trim(),
          voipbinAccessKey: (env.VOIPBIN_ACCESS_KEY ?? "").trim(),
          voipbinBaseUrl: (env.VOIPBIN_BASE_URL ?? "").trim() || undefined,
        });
        if (rel.released) {
          await db
            .prepare(`UPDATE number_replacement_jobs SET old_number_released = 1, updated_at = ? WHERE id = ?`)
            .bind(nowMs, job.id)
            .run();
        }
      } catch (err) {
        console.error("Gagal melepas nomor lama setelah replacement berhasil", {
          jobId: job.id,
          providerKey: oldNumber.provider_key,
          errorName: err instanceof Error ? err.name : "UnknownError",
        });
      }
    }
  }

  return {
    status: "REPLACED",
    newNumberId,
    note: successNote,
  };
}

/**
 * Sweep berkala untuk Cloudflare Cron Trigger:
 * 1. Pulihkan lock `REPLACING` yang macet/timeout.
 * 2. Tandai nomor aktif yang sudah melewati `expires_at` sebagai `EXPIRED`.
 * 3. Antrekan job pergantian bagi nomor yang mendekati atau mencapai kedaluwarsa (`auto_replace_enabled = 1`).
 * 4. Eksekusi job `REPLACEMENT_PENDING` yang sudah jatuh tempo retry.
 */
export async function runAutoReplacementSweep(
  env: Env,
  registry: ProviderAdapterRegistry,
  nowMs: number
): Promise<ReplacementSweepSummary> {
  const db = env.DB;
  const leadTimeMs = parseReplacementLeadTimeMs(env);
  const horizonMs = nowMs + leadTimeMs;
  const summary: ReplacementSweepSummary = {
    scannedExpiring: 0,
    queuedJobs: 0,
    recoveredStaleLocks: 0,
    processedJobs: 0,
    replacedCount: 0,
    pendingCount: 0,
    failedCount: 0,
  };

  // 1. Pulihkan lock REPLACING yang stale.
  const stuckJobsRes = await db
    .prepare(
      `SELECT * FROM number_replacement_jobs
       WHERE status = 'REPLACING'
       LIMIT ?`
    )
    .bind(LIMITS.REPLACEMENT_SWEEP_BATCH_SIZE)
    .all<NumberReplacementJobRow>();

  for (const job of stuckJobsRes.results ?? []) {
    if (isProcessingLockStale(job.lock_started_at, nowMs, LIMITS.REPLACEMENT_STALE_MS)) {
      summary.recoveredStaleLocks++;
      const status = await deferJobToPending(
        db,
        job,
        job.attempts,
        "LOCK_TIMEOUT_RECOVERED",
        "Proses pergantian sebelumnya terhenti dan dipulihkan otomatis.",
        nowMs,
        false
      );
      if (status === "REPLACEMENT_FAILED") summary.failedCount++;
    }
  }

  // 2. Tandai nomor aktif yang sudah kedaluwarsa (tetapi biarkan histori SMS utuh).
  await db
    .prepare(
      `UPDATE virtual_numbers
       SET status = 'EXPIRED',
           updated_at = ?
       WHERE status = 'ACTIVE'
         AND expires_at IS NOT NULL
         AND expires_at <= ?`
    )
    .bind(nowMs, nowMs)
    .run();

  // 3. Pindai nomor aktif yang akan segera kedaluwarsa atau nomor kedaluwarsa yang belum diganti.
  const expiringRows = await db
    .prepare(
      `SELECT * FROM virtual_numbers
       WHERE auto_replace_enabled = 1
         AND replaced_by_number_id IS NULL
         AND expires_at IS NOT NULL
         AND expires_at <= ?
         AND status IN ('ACTIVE', 'EXPIRED')
         AND (replacement_status IS NULL OR replacement_status = 'REPLACEMENT_FAILED')
       ORDER BY expires_at ASC
       LIMIT ?`
    )
    .bind(horizonMs, LIMITS.REPLACEMENT_SWEEP_BATCH_SIZE)
    .all<VirtualNumberRow>();

  const expiringList = expiringRows.results ?? [];
  summary.scannedExpiring = expiringList.length;

  for (const num of expiringList) {
    // Hanya antrekan ulang job REPLACEMENT_FAILED secara otomatis jika belum lewat batas / lewat 12 jam cooldown.
    if (num.replacement_status === "REPLACEMENT_FAILED") {
      const lastJob = await db
        .prepare(
          `SELECT updated_at FROM number_replacement_jobs
           WHERE user_id = ? AND old_number_id = ?
           ORDER BY created_at DESC LIMIT 1`
        )
        .bind(num.user_id, num.id)
        .first<{ updated_at: number }>();
      if (lastJob && nowMs - lastJob.updated_at < 12 * 60 * 60 * 1000) {
        continue;
      }
    }
    const reason: ReplacementReason =
      num.expires_at !== null && num.expires_at <= nowMs
        ? "EXPIRED"
        : "EXPIRING_SOON";
    const queued = await queueReplacementJob(db, num, reason, nowMs, num.provider_key);
    if (queued.created) {
      summary.queuedJobs++;
    }
  }

  // 4. Jalankan job REPLACEMENT_PENDING yang sudah waktunya dieksekusi/retry.
  const dueJobsRes = await db
    .prepare(
      `SELECT * FROM number_replacement_jobs
       WHERE status = 'REPLACEMENT_PENDING'
         AND (next_retry_at IS NULL OR next_retry_at <= ?)
       ORDER BY next_retry_at ASC, created_at ASC
       LIMIT ?`
    )
    .bind(nowMs, LIMITS.REPLACEMENT_SWEEP_BATCH_SIZE)
    .all<NumberReplacementJobRow>();

  for (const job of dueJobsRes.results ?? []) {
    summary.processedJobs++;
    const result = await executeReplacementJob(db, job, env, registry, nowMs);
    if (result.status === "REPLACED") summary.replacedCount++;
    else if (result.status === "REPLACEMENT_PENDING") summary.pendingCount++;
    else if (result.status === "REPLACEMENT_FAILED") summary.failedCount++;
  }

  return summary;
}
