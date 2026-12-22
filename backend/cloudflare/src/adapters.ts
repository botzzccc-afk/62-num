import type {
  NumberProviderAdapter,
  ProviderCapabilities,
  ProvisionOutcome,
  ProvisionRequestContext,
} from "./types";
import { VoipbinVirtualProviderAdapter } from "./voipbinAdapter";

export const PROVIDER_NOT_CONFIGURED_REASON =
  "PROVIDER_NOT_CONFIGURED: Belum tersedia penyedia resmi nomor virtual Indonesia (+62) yang terkonfigurasi dan memenuhi syarat gratis, permanen, eksklusif, serta SMS masuk.";

export function meetsStrictFreePermanentRequirements(
  capabilities: ProviderCapabilities
): boolean {
  return (
    capabilities.configured &&
    capabilities.supportsIndonesiaE164 &&
    capabilities.supportsFree &&
    capabilities.costModel === "FREE" &&
    capabilities.supportsPermanent &&
    capabilities.supportsExclusive &&
    capabilities.canAllocateDedicated &&
    capabilities.supportsInboundSms &&
    capabilities.supportsExternalSms
  );
}

/**
 * Evaluasi kelayakan provider untuk **auto number replacement** tanpa biaya:
 * - Wajib gratis (`costModel === "FREE"` dan `supportsFree === true`). Tidak pernah membeli layanan berbayar.
 * - Wajib mendukung nomor khusus/eksklusif (`canAllocateDedicated && supportsExclusive`).
 * - Wajib mendukung SMS eksternal dari jaringan seluler/PSTN (`supportsExternalSms && supportsInboundSms`).
 * - Wajib mendukung webhook SMS masuk (`supportsInboundSmsWebhook`).
 * - Wajib format Indonesia (+62) untuk alur nomor utama.
 * - Nomor virtual internal VoIPBIN (+899) otomatis TIDAK memenuhi syarat SMS seluler biasa.
 */
export function isEligibleForFreeExternalSmsReplacement(
  capabilities: ProviderCapabilities
): { eligible: boolean; reason: string; priorityScore: number } {
  if (!capabilities.configured) {
    return {
      eligible: false,
      reason: `Provider ${capabilities.key} belum dikonfigurasi.`,
      priorityScore: 0,
    };
  }
  if (capabilities.costModel !== "FREE" || !capabilities.supportsFree) {
    return {
      eligible: false,
      reason: `Ditolak oleh aturan biaya: provider ${capabilities.key} bukan layanan gratis (costModel=${capabilities.costModel}).`,
      priorityScore: 0,
    };
  }
  if (
    typeof capabilities.freeQuotaRemaining === "number" &&
    capabilities.freeQuotaRemaining <= 0
  ) {
    return {
      eligible: false,
      reason: `Kuota gratis provider ${capabilities.key} sedang habis.`,
      priorityScore: 0,
    };
  }
  if (!capabilities.canAllocateDedicated || !capabilities.supportsExclusive) {
    return {
      eligible: false,
      reason: `Provider ${capabilities.key} tidak mendukung alokasi nomor khusus/eksklusif.`,
      priorityScore: 0,
    };
  }
  if (!capabilities.supportsExternalSms || !capabilities.supportsInboundSms) {
    return {
      eligible: false,
      reason: `Provider ${capabilities.key} tidak mendukung SMS masuk dari jaringan seluler/PSTN eksternal.`,
      priorityScore: 0,
    };
  }
  if (!capabilities.supportsInboundSmsWebhook) {
    return {
      eligible: false,
      reason: `Provider ${capabilities.key} belum mendukung webhook SMS masuk.`,
      priorityScore: 0,
    };
  }
  if (!capabilities.supportsIndonesiaE164) {
    return {
      eligible: false,
      reason: `Provider ${capabilities.key} tidak mendukung format E.164 Indonesia (+62).`,
      priorityScore: 0,
    };
  }

  let priorityScore = 100;
  if (capabilities.supportsPermanent) priorityScore += 40;
  if (capabilities.webhookSignatureSupported) priorityScore += 20;
  if (capabilities.supportsNumberRelease) priorityScore += 10;
  if (
    typeof capabilities.freeQuotaRemaining === "number" &&
    capabilities.freeQuotaRemaining > 0
  ) {
    priorityScore += Math.min(capabilities.freeQuotaRemaining, 20);
  }

  return {
    eligible: true,
    reason: "Memenuhi seluruh syarat gratis, eksklusif, SMS eksternal (+62), dan webhook.",
    priorityScore,
  };
}

/**
 * Adapter default ketika belum ada penyedia resmi Indonesia (+62) yang aktif.
 * Sengaja tidak mengarang endpoint, nomor, SMS, OTP, maupun klaim WhatsApp.
 */
export class UnconfiguredProviderAdapter implements NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities = {
    key: "none_configured",
    displayName: "Belum Ada Penyedia Terkonfigurasi",
    configured: false,
    supportsIndonesiaE164: false,
    supportsFree: false,
    supportsPermanent: false,
    supportsExclusive: false,
    supportsInboundSms: false,
    canAllocateDedicated: false,
    supportsExternalSms: false,
    supportsInboundSmsWebhook: false,
    costModel: "UNKNOWN",
    estimatedExpiryMs: null,
    freeQuotaRemaining: 0,
    supportsNumberRelease: false,
    webhookSignatureSupported: false,
    whatsappOfficialProofAvailable: false,
    whatsappEvidenceReference: null,
  };

  async provisionIndonesianNumber(
    _context: ProvisionRequestContext
  ): Promise<ProvisionOutcome> {
    return {
      allocated: false,
      status: "PROVIDER_NOT_CONFIGURED",
      providerName: this.capabilities.displayName,
      reason: PROVIDER_NOT_CONFIGURED_REASON,
    };
  }
}

/**
 * Kontrak placeholder untuk penyedia dedicated resmi yang akan disambungkan
 * oleh operator menggunakan secret di Cloudflare Workers Secrets.
 */
export class OfficialProviderContractAdapter implements NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities;

  constructor(key: string, displayName: string) {
    this.capabilities = {
      key,
      displayName,
      configured: false,
      supportsIndonesiaE164: false,
      supportsFree: false,
      supportsPermanent: false,
      supportsExclusive: true,
      supportsInboundSms: false,
      canAllocateDedicated: true,
      supportsExternalSms: false,
      supportsInboundSmsWebhook: false,
      costModel: "UNKNOWN",
      estimatedExpiryMs: null,
      freeQuotaRemaining: null,
      supportsNumberRelease: false,
      webhookSignatureSupported: false,
      whatsappOfficialProofAvailable: false,
      whatsappEvidenceReference: null,
    };
  }

  async provisionIndonesianNumber(
    context: ProvisionRequestContext
  ): Promise<ProvisionOutcome> {
    if (!context.apiKey || !context.apiSecret) {
      return {
        allocated: false,
        status: "PROVIDER_NOT_CONFIGURED",
        providerName: this.capabilities.displayName,
        reason: `PROVIDER_NOT_CONFIGURED: Secret Cloudflare untuk adapter ${this.capabilities.key} belum dikonfigurasi.`,
      };
    }

    return {
      allocated: false,
      status: "PROVIDER_NOT_CONFIGURED",
      providerName: this.capabilities.displayName,
      reason: `PROVIDER_NOT_CONFIGURED: Adapter ${this.capabilities.key} belum terikat ke API resmi penyedia. Tambahkan pemanggilan API resmi sebelum mengaktifkan alokasi.`,
    };
  }
}

export class ProviderAdapterRegistry {
  private readonly adapters = new Map<string, NumberProviderAdapter>();
  private readonly fallback: NumberProviderAdapter;

  constructor(adapters: NumberProviderAdapter[]) {
    this.fallback = new UnconfiguredProviderAdapter();
    this.register(this.fallback);
    for (const adapter of adapters) {
      this.register(adapter);
    }
  }

  register(adapter: NumberProviderAdapter): void {
    this.adapters.set(adapter.capabilities.key.toLowerCase(), adapter);
  }

  resolve(adapterKey: string): NumberProviderAdapter {
    const normalized = adapterKey.trim().toLowerCase();
    if (!normalized || normalized === "none") {
      return this.fallback;
    }
    return this.adapters.get(normalized) ?? this.fallback;
  }

  listAdapters(): NumberProviderAdapter[] {
    return Array.from(this.adapters.values());
  }

  listCapabilities(): ProviderCapabilities[] {
    return Array.from(this.adapters.values()).map((a) => a.capabilities);
  }
}

export function createDefaultProviderRegistry(): ProviderAdapterRegistry {
  return new ProviderAdapterRegistry([
    new VoipbinVirtualProviderAdapter(),
    new OfficialProviderContractAdapter(
      "official_dedicated_adapter",
      "Adapter Penyedia Dedicated Resmi (Belum Terikat)"
    ),
  ]);
}
