import type {
  NotificationKind,
  NumberReplacementJobRow,
  NumberRequestRow,
  PrivacyAuditLogRow,
  PrivacyEventType,
  RateLimitRow,
  SmsMessageRow,
  UserNotificationRow,
  UserProfileRow,
  ValidatedPrivacySettingsInput,
  VerifiedFirebaseUser,
  VirtualNumberRow,
} from "./types";
import { LIMITS, buildRandomId } from "./validation";

export function mapProfileDto(row: UserProfileRow) {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    email: row.email,
    photoUrl: row.photo_url,
    maskOtpByDefault: row.mask_otp_by_default === 1,
    maskNumbersOnDashboard: row.mask_numbers_on_dashboard === 1,
    hideMessagePreview: row.hide_message_preview === 1,
    autoDeleteDays: row.auto_delete_days,
    otpHighlightEnabled: row.otp_highlight_enabled === 1,
    privacyAuditEnabled: row.privacy_audit_enabled === 1,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export function mapVirtualNumberDto(row: VirtualNumberRow) {
  return {
    id: row.id,
    userId: row.user_id,
    e164Number: row.e164_number,
    providerKey: row.provider_key,
    providerName: row.provider_name,
    numberType: row.number_type,
    status: row.status,
    exclusive: row.exclusive === 1,
    inboundSmsSupported: row.inbound_sms_supported === 1,
    whatsappEligible: row.whatsapp_eligible === 1,
    whatsappSupportStatus: row.whatsapp_support_status,
    whatsappEvidenceReference: row.whatsapp_evidence_reference,
    label: row.label,
    costModel: row.cost_model ?? "UNKNOWN",
    pstnSmsCapable: row.pstn_sms_capable === 1,
    replacementStatus: row.replacement_status ?? null,
    replacementNote: row.replacement_note ?? null,
    replacedByNumberId: row.replaced_by_number_id ?? null,
    replacesNumberId: row.replaces_number_id ?? null,
    autoReplaceEnabled: row.auto_replace_enabled !== 0,
    expiresAtMs: row.expires_at,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export function mapNumberRequestDto(row: NumberRequestRow) {
  return {
    id: row.id,
    userId: row.user_id,
    countryCode: row.country_code,
    preferredType: row.preferred_type,
    purpose: row.purpose,
    providerKey: row.provider_key,
    status: row.status,
    statusNote: row.status_note,
    allocatedNumberId: row.allocated_number_id,
    processingAttempt: row.processing_attempt,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export function mapReplacementJobDto(row: NumberReplacementJobRow) {
  return {
    id: row.id,
    userId: row.user_id,
    oldNumberId: row.old_number_id,
    newNumberId: row.new_number_id,
    status: row.status,
    reason: row.reason,
    preferredProviderKey: row.preferred_provider_key,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    nextRetryAtMs: row.next_retry_at,
    statusNote: row.status_note,
    oldNumberReleased: row.old_number_released === 1,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export function mapNotificationDto(row: UserNotificationRow) {
  return {
    id: row.id,
    userId: row.user_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    relatedNumberId: row.related_number_id,
    jobId: row.job_id,
    read: row.read === 1,
    createdAtMs: row.created_at,
    readAtMs: row.read_at,
  };
}

export function mapSmsMessageDto(row: SmsMessageRow) {
  return {
    id: row.id,
    userId: row.user_id,
    virtualNumberId: row.virtual_number_id,
    recipientNumber: row.recipient_number,
    sender: row.sender,
    body: row.body,
    detectedOtp: row.detected_otp,
    hasOtp: row.has_otp === 1,
    read: row.read === 1,
    archived: row.archived === 1,
    pinned: row.pinned === 1,
    providerMessageId: row.provider_message_id,
    receivedAtMs: row.received_at,
    createdAtMs: row.created_at,
    updatedAtMs: row.updated_at,
  };
}

export function mapPrivacyLogDto(row: PrivacyAuditLogRow) {
  return {
    id: row.id,
    userId: row.user_id,
    eventType: row.event_type,
    summary: row.summary,
    createdAtMs: row.created_at,
  };
}

export async function appendPrivacyLog(
  db: D1Database,
  uid: string,
  eventType: PrivacyEventType,
  summary: string,
  nowMs: number
): Promise<PrivacyAuditLogRow> {
  const id = await buildRandomId("log");
  const cleanSummary = summary.trim().slice(0, LIMITS.AUDIT_SUMMARY_MAX);
  await db
    .prepare(
      `INSERT INTO privacy_audit_logs (id, user_id, event_type, summary, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(id, uid, eventType, cleanSummary, nowMs)
    .run();
  return {
    id,
    user_id: uid,
    event_type: eventType,
    summary: cleanSummary,
    created_at: nowMs,
  };
}

export async function appendUserNotification(
  db: D1Database,
  params: {
    userId: string;
    kind: NotificationKind;
    title: string;
    body: string;
    relatedNumberId?: string | null;
    jobId?: string | null;
    nowMs: number;
  }
): Promise<UserNotificationRow> {
  const id = await buildRandomId("ntf");
  const title = params.title.trim().slice(0, 120);
  const body = params.body.trim().slice(0, 320);
  await db
    .prepare(
      `INSERT INTO user_notifications (
         id, user_id, kind, title, body, related_number_id, job_id, read, created_at, read_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`
    )
    .bind(
      id,
      params.userId,
      params.kind,
      title,
      body,
      params.relatedNumberId ?? null,
      params.jobId ?? null,
      params.nowMs
    )
    .run();
  return {
    id,
    user_id: params.userId,
    kind: params.kind,
    title,
    body,
    related_number_id: params.relatedNumberId ?? null,
    job_id: params.jobId ?? null,
    read: 0,
    created_at: params.nowMs,
    read_at: null,
  };
}

export async function ensureUserProfile(
  db: D1Database,
  user: VerifiedFirebaseUser,
  nowMs: number
): Promise<UserProfileRow> {
  const displayName = (user.name || "Pengguna +62").slice(0, LIMITS.DISPLAY_NAME_MAX);
  const email = (user.email || "").slice(0, LIMITS.EMAIL_MAX);

  const inserted = await db
    .prepare(
      `INSERT INTO user_profiles (
         user_id, display_name, email, photo_url,
         mask_otp_by_default, mask_numbers_on_dashboard, hide_message_preview,
         auto_delete_days, otp_highlight_enabled, privacy_audit_enabled,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, 1, 0, 1, 30, 1, 1, ?, ?)
       ON CONFLICT (user_id) DO NOTHING`
    )
    .bind(user.uid, displayName, email, user.picture, nowMs, nowMs)
    .run();

  if (inserted.meta.changes > 0) {
    await appendPrivacyLog(
      db,
      user.uid,
      "LOGIN",
      "Akun pribadi Private Number +62 diinisialisasi di Cloudflare D1 dengan isolasi UID.",
      nowMs
    );
  }

  const row = await db
    .prepare(`SELECT * FROM user_profiles WHERE user_id = ? LIMIT 1`)
    .bind(user.uid)
    .first<UserProfileRow>();

  if (!row) {
    throw new Error("PROFILE_INIT_FAILED");
  }
  return row;
}

export async function updateUserPrivacy(
  db: D1Database,
  uid: string,
  input: ValidatedPrivacySettingsInput,
  nowMs: number
): Promise<UserProfileRow | null> {
  const updated = await db
    .prepare(
      `UPDATE user_profiles
       SET mask_otp_by_default = ?,
           mask_numbers_on_dashboard = ?,
           hide_message_preview = ?,
           auto_delete_days = ?,
           otp_highlight_enabled = ?,
           privacy_audit_enabled = ?,
           updated_at = ?
       WHERE user_id = ?`
    )
    .bind(
      input.maskOtpByDefault ? 1 : 0,
      input.maskNumbersOnDashboard ? 1 : 0,
      input.hideMessagePreview ? 1 : 0,
      input.autoDeleteDays,
      input.otpHighlightEnabled ? 1 : 0,
      input.privacyAuditEnabled ? 1 : 0,
      nowMs,
      uid
    )
    .run();

  if (updated.meta.changes === 0) {
    return null;
  }

  if (input.privacyAuditEnabled) {
    await appendPrivacyLog(
      db,
      uid,
      "PRIVACY_UPDATED",
      `Preferensi privasi akun & retensi (${input.autoDeleteDays} hari) disimpan.`,
      nowMs
    );
  }

  return db
    .prepare(`SELECT * FROM user_profiles WHERE user_id = ? LIMIT 1`)
    .bind(uid)
    .first<UserProfileRow>();
}

export async function listVirtualNumbers(
  db: D1Database,
  uid: string
): Promise<VirtualNumberRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM virtual_numbers WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<VirtualNumberRow>();
  return res.results ?? [];
}

export async function listNumberRequests(
  db: D1Database,
  uid: string
): Promise<NumberRequestRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM number_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<NumberRequestRow>();
  return res.results ?? [];
}

export async function listReplacementJobs(
  db: D1Database,
  uid: string
): Promise<NumberReplacementJobRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM number_replacement_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<NumberReplacementJobRow>();
  return res.results ?? [];
}

export async function listUserNotifications(
  db: D1Database,
  uid: string
): Promise<UserNotificationRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM user_notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<UserNotificationRow>();
  return res.results ?? [];
}

export async function listSmsMessages(
  db: D1Database,
  uid: string
): Promise<SmsMessageRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM sms_messages WHERE user_id = ? ORDER BY received_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<SmsMessageRow>();
  return res.results ?? [];
}

export async function listPrivacyLogs(
  db: D1Database,
  uid: string
): Promise<PrivacyAuditLogRow[]> {
  const res = await db
    .prepare(
      `SELECT * FROM privacy_audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`
    )
    .bind(uid, LIMITS.MAX_LIST_LIMIT)
    .all<PrivacyAuditLogRow>();
  return res.results ?? [];
}

export async function getRateLimitRow(
  db: D1Database,
  uid: string
): Promise<RateLimitRow | null> {
  return db
    .prepare(`SELECT * FROM rate_limits WHERE user_id = ? LIMIT 1`)
    .bind(uid)
    .first<RateLimitRow>();
}
