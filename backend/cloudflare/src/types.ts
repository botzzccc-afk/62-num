export type PreferredNumberType = "PERMANENT_FREE" | "EXCLUSIVE_DEDICATED";

export type NumberRequestStatus =
  | "PENDING_PROVIDER"
  | "PROCESSING"
  | "PROVIDER_NOT_CONFIGURED"
  | "UNAVAILABLE"
  | "CANCELLED"
  | "FULFILLED";

export type NumberStatus = "ACTIVE" | "INACTIVE" | "EXPIRED";

export type NumberType = "TEMPORARY" | "DEDICATED_RENTED" | "UNSUPPORTED";

export type CostModel = "FREE" | "PAID" | "UNKNOWN";

export type ReplacementStatus =
  | "REPLACEMENT_PENDING"
  | "REPLACING"
  | "REPLACED"
  | "REPLACEMENT_FAILED";

export type ReplacementReason =
  | "EXPIRING_SOON"
  | "EXPIRED"
  | "MANUAL_TRIGGER";

export type NotificationKind =
  | "NUMBER_REPLACED"
  | "REPLACEMENT_PENDING"
  | "REPLACEMENT_FAILED";

export type WhatsappSupportStatus =
  | "UNVERIFIED"
  | "NOT_SUPPORTED"
  | "OFFICIAL_VERIFIED";

export type PrivacyEventType =
  | "LOGIN"
  | "PRIVACY_UPDATED"
  | "NUMBER_REQUESTED"
  | "REQUEST_CANCELLED"
  | "HISTORY_CLEARED"
  | "SMS_DELETED"
  | "ADAPTER_CHECKED"
  | "NUMBER_REPLACED"
  | "REPLACEMENT_PENDING"
  | "REPLACEMENT_FAILED";

export interface Env {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
  PROVIDER_ADAPTER?: string;
  ALLOWED_ORIGINS?: string;
  REPLACEMENT_LEAD_TIME_HOURS?: string;
  PROVIDER_API_KEY?: string;
  PROVIDER_API_SECRET?: string;
  PROVIDER_WEBHOOK_TOKEN?: string;
  PROVIDER_WEBHOOK_SIGNING_SECRET?: string;
  VOIPBIN_ACCESS_KEY?: string;
  VOIPBIN_BASE_URL?: string;
  VOIPBIN_CALL_FLOW_ID?: string;
  VOIPBIN_MESSAGE_FLOW_ID?: string;
}

export interface ProviderCapabilities {
  readonly key: string;
  readonly displayName: string;
  readonly configured: boolean;
  readonly supportsIndonesiaE164: boolean;
  readonly supportsVirtualVoipbin?: boolean;
  readonly numberPrefix?: string | null;
  readonly supportsFree: boolean;
  readonly supportsPermanent: boolean;
  readonly supportsExclusive: boolean;
  readonly supportsInboundSms: boolean;
  // Evaluasi multi-provider lengkap untuk auto-replacement.
  readonly canAllocateDedicated: boolean;
  readonly supportsExternalSms: boolean;
  readonly supportsInboundSmsWebhook: boolean;
  readonly costModel: CostModel;
  readonly estimatedExpiryMs: number | null;
  readonly freeQuotaRemaining: number | null;
  readonly supportsNumberRelease: boolean;
  readonly webhookSignatureSupported: boolean;
  readonly whatsappOfficialProofAvailable: boolean;
  readonly whatsappEvidenceReference: string | null;
  readonly note?: string | null;
}

export interface ProviderAvailabilityReport {
  readonly available: boolean;
  readonly freeQuotaRemaining: number | null;
  readonly costModel: CostModel;
  readonly reason: string;
}

export interface ProvisionRequestContext {
  readonly userId: string;
  readonly requestId: string;
  readonly preferredType: PreferredNumberType;
  readonly purpose: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly voipbinAccessKey?: string;
  readonly voipbinBaseUrl?: string;
  readonly voipbinCallFlowId?: string;
  readonly voipbinMessageFlowId?: string;
  readonly excludedNumbers?: ReadonlySet<string>;
}

export interface ReleaseNumberContext {
  readonly userId: string;
  readonly e164Number: string;
  readonly providerReferenceId: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  readonly voipbinAccessKey?: string;
  readonly voipbinBaseUrl?: string;
}

export interface ReleaseNumberOutcome {
  readonly released: boolean;
  readonly reason: string;
}

export type ProvisionOutcome =
  | {
      readonly allocated: false;
      readonly status: "PROVIDER_NOT_CONFIGURED" | "UNAVAILABLE";
      readonly reason: string;
      readonly providerName: string;
      readonly retryable?: boolean;
      readonly quotaExhausted?: boolean;
    }
  | {
      readonly allocated: true;
      readonly e164Number: string;
      readonly providerName: string;
      readonly providerReferenceId: string;
      readonly numberType: "TEMPORARY" | "DEDICATED_RENTED";
      readonly exclusive: boolean;
      readonly inboundSmsSupported: boolean;
      readonly pstnSmsCapable?: boolean;
      readonly costModel?: CostModel;
      readonly whatsappOfficialEvidenceVerified: boolean;
      readonly whatsappEvidenceReference: string | null;
      readonly expiresAtMs?: number;
      readonly numberPrefixType?: "INDONESIA_E164" | "VOIPBIN_VIRTUAL";
      readonly whatsappSupportStatusOverride?: WhatsappSupportStatus;
      readonly labelOverride?: string;
      readonly statusNoteOverride?: string;
    };

export interface NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  provisionIndonesianNumber(
    context: ProvisionRequestContext
  ): Promise<ProvisionOutcome>;
  checkAvailability?(
    context: ProvisionRequestContext
  ): Promise<ProviderAvailabilityReport>;
  releaseNumber?(
    context: ReleaseNumberContext
  ): Promise<ReleaseNumberOutcome>;
}

export interface VerifiedFirebaseUser {
  readonly uid: string;
  readonly email: string;
  readonly name: string;
  readonly picture: string | null;
  readonly emailVerified: boolean;
}

export interface ValidatedNumberRequestInput {
  requestId: string;
  countryCode: string;
  preferredType: PreferredNumberType;
  purpose: string;
  providerKey: string;
}

export interface ValidatedSmsWebhookPayload {
  providerKey: string;
  providerMessageId: string;
  recipientNumber: string;
  sender: string;
  body: string;
  receivedAtMs: number;
}

export interface ValidatedPrivacySettingsInput {
  maskOtpByDefault: boolean;
  maskNumbersOnDashboard: boolean;
  hideMessagePreview: boolean;
  autoDeleteDays: number;
  otpHighlightEnabled: boolean;
  privacyAuditEnabled: boolean;
}

export interface UserProfileRow {
  user_id: string;
  display_name: string;
  email: string;
  photo_url: string | null;
  mask_otp_by_default: number;
  mask_numbers_on_dashboard: number;
  hide_message_preview: number;
  auto_delete_days: number;
  otp_highlight_enabled: number;
  privacy_audit_enabled: number;
  created_at: number;
  updated_at: number;
}

export interface NumberRequestRow {
  id: string;
  user_id: string;
  country_code: string;
  preferred_type: PreferredNumberType;
  purpose: string;
  provider_key: string;
  status: NumberRequestStatus;
  status_note: string | null;
  allocated_number_id: string | null;
  processing_started_at_ms: number | null;
  processing_attempt: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface VirtualNumberRow {
  id: string;
  user_id: string;
  e164_number: string;
  provider_key: string;
  provider_name: string;
  provider_reference_id?: string | null;
  number_type: NumberType;
  status: NumberStatus;
  exclusive: number;
  inbound_sms_supported: number;
  whatsapp_eligible: number;
  whatsapp_support_status: WhatsappSupportStatus;
  whatsapp_evidence_reference: string | null;
  label: string;
  cost_model?: CostModel | null;
  pstn_sms_capable?: number | null;
  replacement_status?: ReplacementStatus | null;
  replacement_note?: string | null;
  replaced_by_number_id?: string | null;
  replaces_number_id?: string | null;
  auto_replace_enabled?: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface NumberReplacementJobRow {
  id: string;
  user_id: string;
  old_number_id: string;
  new_number_id: string | null;
  status: ReplacementStatus;
  reason: ReplacementReason;
  preferred_provider_key: string | null;
  attempts: number;
  max_attempts: number;
  next_retry_at: number | null;
  lock_started_at: number | null;
  last_error: string | null;
  status_note: string | null;
  old_number_released: number;
  notified_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface UserNotificationRow {
  id: string;
  user_id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  related_number_id: string | null;
  job_id: string | null;
  read: number;
  created_at: number;
  read_at: number | null;
}

export interface SmsMessageRow {
  id: string;
  user_id: string;
  virtual_number_id: string;
  recipient_number: string;
  sender: string;
  body: string;
  detected_otp: string | null;
  has_otp: number;
  read: number;
  archived: number;
  pinned: number;
  provider_message_id: string;
  received_at: number;
  created_at: number;
  updated_at: number;
}

export interface PrivacyAuditLogRow {
  id: string;
  user_id: string;
  event_type: PrivacyEventType;
  summary: string;
  created_at: number;
}

export interface RateLimitRow {
  user_id: string;
  window_start_ms: number;
  last_request_ms: number;
  count: number;
  updated_at: number;
}
