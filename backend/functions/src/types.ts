import type { FieldValue, Timestamp } from "firebase-admin/firestore";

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
      readonly expiresAt?: Timestamp;
    };

export interface NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  provisionIndonesianNumber(
    context: ProvisionRequestContext
  ): Promise<ProvisionOutcome>;
}

export interface VirtualNumberDocument {
  userId: string;
  e164Number: string;
  providerKey: string;
  providerName: string;
  numberType: NumberType;
  status: NumberStatus;
  exclusive: boolean;
  inboundSmsSupported: boolean;
  whatsappEligible: boolean;
  whatsappSupportStatus: WhatsappSupportStatus;
  whatsappEvidenceReference?: string;
  label: string;
  expiresAt?: Timestamp;
  createdAt: Timestamp | FieldValue;
  updatedAt: Timestamp | FieldValue;
}

export interface NumberRequestDocument {
  userId: string;
  countryCode: "+62";
  preferredType: PreferredNumberType;
  purpose: string;
  providerKey: string;
  status: NumberRequestStatus;
  statusNote?: string;
  allocatedNumberId?: string;
  processingStartedAtMs?: number;
  processingAttempt?: number;
  lastError?: string;
  createdAt: Timestamp | FieldValue;
  updatedAt: Timestamp | FieldValue;
}

export interface NumberRegistryDocument {
  userId: string;
  virtualNumberId: string;
  e164Number: string;
  providerKey: string;
  providerName: string;
  status: NumberStatus;
  exclusive: boolean;
  inboundSmsSupported: boolean;
  whatsappEligible: boolean;
  whatsappSupportStatus: WhatsappSupportStatus;
  createdAt: Timestamp | FieldValue;
  updatedAt: Timestamp | FieldValue;
}

export interface ValidatedSmsWebhookPayload {
  providerKey: string;
  providerMessageId: string;
  recipientNumber: string;
  sender: string;
  body: string;
  receivedAtIso: string | null;
}

export interface ValidatedNumberRequestInput {
  requestId: string;
  preferredType: PreferredNumberType;
  purpose: string;
  providerKey: string;
}
