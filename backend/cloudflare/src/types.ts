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
  | "ADAPTER_CHECKED";

export interface Env {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
  PROVIDER_ADAPTER?: string;
  ALLOWED_ORIGINS?: string;
  PROVIDER_API_KEY?: string;
  PROVIDER_API_SECRET?: string;
  PROVIDER_WEBHOOK_TOKEN?: string;
}

export interface ProviderCapabilities {
  readonly key: string;
  readonly displayName: string;
  readonly configured: boolean;
  readonly supportsIndonesiaE164: boolean;
  readonly supportsFree: boolean;
  readonly supportsPermanent: boolean;
  readonly supportsExclusive: boolean;
  readonly supportsInboundSms: boolean;
  readonly whatsappOfficialProofAvailable: boolean;
  readonly whatsappEvidenceReference: string | null;
}

export interface ProvisionRequestContext {
  readonly userId: string;
  readonly requestId: string;
  readonly preferredType: PreferredNumberType;
  readonly purpose: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

export type ProvisionOutcome =
  | {
      readonly allocated: false;
      readonly status: "PROVIDER_NOT_CONFIGURED" | "UNAVAILABLE";
      readonly reason: string;
      readonly providerName: string;
    }
  | {
      readonly allocated: true;
      readonly e164Number: string;
      readonly providerName: string;
      readonly providerReferenceId: string;
      readonly numberType: "TEMPORARY" | "DEDICATED_RENTED";
      readonly exclusive: boolean;
      readonly inboundSmsSupported: boolean;
      readonly whatsappOfficialEvidenceVerified: boolean;
      readonly whatsappEvidenceReference: string | null;
      readonly expiresAtMs?: number;
    };

export interface NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  provisionIndonesianNumber(
    context: ProvisionRequestContext
  ): Promise<ProvisionOutcome>;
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
  number_type: NumberType;
  status: NumberStatus;
  exclusive: number;
  inbound_sms_supported: number;
  whatsapp_eligible: number;
  whatsapp_support_status: WhatsappSupportStatus;
  whatsapp_evidence_reference: string | null;
  label: string;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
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
