import type {
  NumberProviderAdapter,
  ProviderCapabilities,
  ProvisionOutcome,
  ProvisionRequestContext,
} from "./types";

export const PROVIDER_NOT_CONFIGURED_REASON =
  "PROVIDER_NOT_CONFIGURED: Belum tersedia penyedia resmi nomor virtual Indonesia (+62) yang terkonfigurasi dan memenuhi syarat gratis, permanen, eksklusif, serta SMS masuk.";

export function meetsStrictFreePermanentRequirements(
  capabilities: ProviderCapabilities
): boolean {
  return (
    capabilities.configured &&
    capabilities.supportsIndonesiaE164 &&
    capabilities.supportsFree &&
    capabilities.supportsPermanent &&
    capabilities.supportsExclusive &&
    capabilities.supportsInboundSms
  );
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

  listCapabilities(): ProviderCapabilities[] {
    return Array.from(this.adapters.values()).map((a) => a.capabilities);
  }
}

export function createDefaultProviderRegistry(): ProviderAdapterRegistry {
  return new ProviderAdapterRegistry([
    new OfficialProviderContractAdapter(
      "official_dedicated_adapter",
      "Adapter Penyedia Dedicated Resmi (Belum Terikat)"
    ),
  ]);
}
