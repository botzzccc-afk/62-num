import type {
  NumberProviderAdapter,
  ProviderCapabilities,
  ProvisionOutcome,
  ProvisionRequestContext,
  ReleaseNumberContext,
  ReleaseNumberOutcome,
} from "./types";
import {
  isPlainObject,
  isValidProviderReferenceId,
  isValidUuid,
  normalizeHttpsBaseUrl,
  normalizeVoipbinVirtualNumber,
} from "./validation";

export const VOIPBIN_PROVIDER_KEY = "voipbin";
export const VOIPBIN_DISPLAY_NAME = "VoIPBIN (Virtual +899 • Non-SMS Seluler)";
export const DEFAULT_VOIPBIN_BASE_URL = "https://api.voipbin.net/v1.0";
export const VOIPBIN_NIL_UUID = "00000000-0000-0000-0000-000000000000";
export const VOIPBIN_VIRTUAL_LABEL = "Nomor Virtual VoIPBIN (+899 • Non-SMS Seluler)";
export const VOIPBIN_VIRTUAL_LIMITATION_NOTE =
  "Nomor virtual VoIPBIN (+899) berhasil dialokasikan untuk akun Anda. Catatan penting: nomor +899 adalah nomor virtual/pengujian internal VoIPBIN dan TIDAK dapat menerima SMS/OTP dari jaringan seluler eksternal maupun WhatsApp.";
export const VOIPBIN_NOT_CONFIGURED_REASON =
  "PROVIDER_NOT_CONFIGURED: Secret VOIPBIN_ACCESS_KEY belum dikonfigurasi di Cloudflare Workers Secrets.";

const DEFAULT_TIMEOUT_MS = 10_000;
const AVAILABLE_NUMBERS_PAGE_SIZE = 20;
const MAX_PROVISION_CANDIDATES = 3;

export interface VoipbinAdapterOptions {
  fetcher?: typeof fetch;
  timeoutMs?: number;
  configured?: boolean;
}

interface VoipbinHttpResult {
  status: number;
  bodyText: string;
}

function buildVoipbinCapabilities(configured: boolean): ProviderCapabilities {
  return {
    key: VOIPBIN_PROVIDER_KEY,
    displayName: VOIPBIN_DISPLAY_NAME,
    configured,
    supportsIndonesiaE164: false,
    supportsVirtualVoipbin: true,
    numberPrefix: "+899",
    supportsFree: true,
    supportsPermanent: false,
    supportsExclusive: true,
    supportsInboundSms: false,
    // Evaluasi multi-provider jujur: VoIPBIN +899 TIDAK dapat menerima SMS seluler/PSTN biasa.
    canAllocateDedicated: true,
    supportsExternalSms: false,
    supportsInboundSmsWebhook: false,
    costModel: "FREE",
    estimatedExpiryMs: null,
    freeQuotaRemaining: null,
    supportsNumberRelease: true,
    webhookSignatureSupported: false,
    whatsappOfficialProofAvailable: false,
    whatsappEvidenceReference: null,
    note: "Nomor virtual gratis VoIPBIN menggunakan prefix +899 dan TIDAK mendukung penerimaan SMS/OTP dari jaringan seluler eksternal maupun WhatsApp. Tidak dipakai sebagai pengganti SMS seluler +62.",
  };
}

function extractAvailableVirtualCandidates(
  rawJson: unknown,
  excludedNumbers?: ReadonlySet<string>
): string[] {
  if (!isPlainObject(rawJson) || !Array.isArray(rawJson.result)) {
    return [];
  }
  const seen = new Set<string>();
  const candidates: string[] = [];

  for (const item of rawJson.result) {
    if (!isPlainObject(item) || typeof item.number !== "string") continue;
    const normalized = normalizeVoipbinVirtualNumber(item.number);
    if (!normalized) continue;
    if (seen.has(normalized)) continue;
    if (excludedNumbers?.has(normalized)) continue;
    seen.add(normalized);
    candidates.push(normalized);
  }
  return candidates;
}

function isConflictResponse(status: number, bodyText: string): boolean {
  if (status === 409) return true;
  if (status === 400) {
    return /already|exist|taken|duplicate|unavailable|in use/i.test(bodyText);
  }
  return false;
}

function mapNonRetryableHttpFailure(status: number): {
  reason: string;
  quotaExhausted: boolean;
} | null {
  if (status === 401 || status === 403) {
    return {
      reason: "Autentikasi VoIPBIN ditolak. Periksa kembali secret VOIPBIN_ACCESS_KEY di Cloudflare Workers Secrets.",
      quotaExhausted: false,
    };
  }
  if (status === 402) {
    return {
      reason: "Akun VoIPBIN memerlukan saldo atau kuota untuk mengalokasikan nomor ini. Dibatalkan sesuai aturan tanpa biaya.",
      quotaExhausted: true,
    };
  }
  if (status === 429) {
    return {
      reason: "Batas permintaan API VoIPBIN sedang tercapai. Silakan coba lagi beberapa saat lagi.",
      quotaExhausted: true,
    };
  }
  return null;
}

/**
 * Adapter resmi VoIPBIN (https://api.voipbin.net/v1.0) untuk nomor virtual gratis (+899).
 *
 * Keamanan & Kejujuran Kapabilitas:
 * - Secret `VOIPBIN_ACCESS_KEY` dikirim melalui header HTTPS `Cookie: accesskey=...`
 *   (bukan query string URL agar tidak bocor ke log akses/proxy, dan tidak pernah ke klien).
 * - `redirect: "manual"` mencegah header kredensial diteruskan pada redirect.
 * - Nomor `+899` secara tegas ditandai `inboundSmsSupported: false`,
 *   `supportsExternalSms: false`, `whatsappEligible: false`, dan
 *   `whatsappSupportStatus: "NOT_SUPPORTED"` karena TIDAK dapat menerima SMS
 *   dari jaringan seluler/PSTN biasa.
 */
export class VoipbinVirtualProviderAdapter implements NumberProviderAdapter {
  readonly capabilities: ProviderCapabilities;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: VoipbinAdapterOptions = {}) {
    this.capabilities = buildVoipbinCapabilities(options.configured ?? false);
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private async callVoipbin(
    url: string,
    accessKey: string,
    init: { method: "GET" | "POST" | "DELETE"; body?: string }
  ): Promise<VoipbinHttpResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      Accept: "application/json",
      // Transport resmi VoIPBIN via Cookie header agar access key tidak tercatat di URL log.
      Cookie: `accesskey=${accessKey}`,
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    try {
      const response = await this.fetcher(url, {
        method: init.method,
        headers,
        body: init.body,
        redirect: "manual",
        signal: controller.signal,
      });
      const bodyText = await response.text().catch(() => "");
      return { status: response.status, bodyText };
    } finally {
      clearTimeout(timer);
    }
  }

  async provisionIndonesianNumber(
    context: ProvisionRequestContext
  ): Promise<ProvisionOutcome> {
    const accessKey = (context.voipbinAccessKey ?? "").trim();
    if (!accessKey) {
      return {
        allocated: false,
        status: "PROVIDER_NOT_CONFIGURED",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason: VOIPBIN_NOT_CONFIGURED_REASON,
      };
    }

    const baseUrl = normalizeHttpsBaseUrl(
      context.voipbinBaseUrl,
      DEFAULT_VOIPBIN_BASE_URL
    );
    if (!baseUrl) {
      return {
        allocated: false,
        status: "UNAVAILABLE",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason: "Konfigurasi VOIPBIN_BASE_URL tidak valid (wajib URL HTTPS tanpa query string).",
      };
    }

    const rawCallFlowId = (context.voipbinCallFlowId ?? "").trim();
    const callFlowId = rawCallFlowId ? rawCallFlowId : VOIPBIN_NIL_UUID;
    const rawMsgFlowId = (context.voipbinMessageFlowId ?? "").trim();
    const messageFlowId = rawMsgFlowId ? rawMsgFlowId : VOIPBIN_NIL_UUID;

    if (!isValidUuid(callFlowId) || !isValidUuid(messageFlowId)) {
      return {
        allocated: false,
        status: "UNAVAILABLE",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason: "Konfigurasi VOIPBIN_CALL_FLOW_ID atau VOIPBIN_MESSAGE_FLOW_ID bukan UUID yang valid.",
      };
    }

    // 1. Ambil daftar nomor virtual gratis melalui GET /v1.0/available_numbers?type=virtual
    const listUrl = `${baseUrl}/available_numbers?type=virtual&page_size=${AVAILABLE_NUMBERS_PAGE_SIZE}`;
    const listRes = await this.callVoipbin(listUrl, accessKey, { method: "GET" });

    if (listRes.status >= 300 && listRes.status < 400) {
      throw new Error("VOIPBIN_UNEXPECTED_REDIRECT");
    }
    if (listRes.status >= 500) {
      throw new Error(`VOIPBIN_LIST_SERVER_ERROR_${listRes.status}`);
    }
    const listAuthOrQuota = mapNonRetryableHttpFailure(listRes.status);
    if (listAuthOrQuota) {
      return {
        allocated: false,
        status: "UNAVAILABLE",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason: listAuthOrQuota.reason,
        retryable: listAuthOrQuota.quotaExhausted,
        quotaExhausted: listAuthOrQuota.quotaExhausted,
      };
    }
    if (listRes.status < 200 || listRes.status >= 300) {
      return {
        allocated: false,
        status: "UNAVAILABLE",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason: `Gagal mengambil nomor virtual VoIPBIN (HTTP ${listRes.status}).`,
      };
    }

    let listJson: unknown;
    try {
      listJson = JSON.parse(listRes.bodyText);
    } catch {
      throw new Error("VOIPBIN_LIST_INVALID_JSON");
    }

    const candidates = extractAvailableVirtualCandidates(
      listJson,
      context.excludedNumbers
    );
    if (candidates.length === 0) {
      return {
        allocated: false,
        status: "UNAVAILABLE",
        providerName: VOIPBIN_DISPLAY_NAME,
        reason:
          "Tidak ada nomor virtual gratis VoIPBIN (+899) baru yang tersedia untuk dialokasikan saat ini.",
        retryable: true,
        quotaExhausted: true,
      };
    }

    // 2. Provision satu nomor yang belum dimiliki pengguna lain via POST /v1.0/numbers
    const attempts = candidates.slice(0, MAX_PROVISION_CANDIDATES);
    for (const candidateNumber of attempts) {
      const payload = JSON.stringify({
        number: candidateNumber,
        type: "virtual",
        call_flow_id: callFlowId,
        message_flow_id: messageFlowId,
        name: "Private Number +62",
        detail: `Allocated for requestId=${context.requestId}`,
      });

      const createRes = await this.callVoipbin(`${baseUrl}/numbers`, accessKey, {
        method: "POST",
        body: payload,
      });

      if (createRes.status >= 300 && createRes.status < 400) {
        throw new Error("VOIPBIN_UNEXPECTED_REDIRECT");
      }
      if (createRes.status >= 500) {
        throw new Error(`VOIPBIN_CREATE_SERVER_ERROR_${createRes.status}`);
      }
      const createAuthOrQuota = mapNonRetryableHttpFailure(createRes.status);
      if (createAuthOrQuota) {
        return {
          allocated: false,
          status: "UNAVAILABLE",
          providerName: VOIPBIN_DISPLAY_NAME,
          reason: createAuthOrQuota.reason,
          retryable: createAuthOrQuota.quotaExhausted,
          quotaExhausted: createAuthOrQuota.quotaExhausted,
        };
      }
      if (isConflictResponse(createRes.status, createRes.bodyText)) {
        continue;
      }
      if (createRes.status < 200 || createRes.status >= 300) {
        return {
          allocated: false,
          status: "UNAVAILABLE",
          providerName: VOIPBIN_DISPLAY_NAME,
          reason: `VoIPBIN menolak provisi nomor virtual (HTTP ${createRes.status}).`,
        };
      }

      let createdJson: unknown;
      try {
        createdJson = JSON.parse(createRes.bodyText);
      } catch {
        throw new Error("VOIPBIN_CREATE_INVALID_JSON");
      }

      if (!isPlainObject(createdJson)) {
        throw new Error("VOIPBIN_CREATE_INVALID_SCHEMA");
      }

      const referenceId =
        typeof createdJson.id === "string" ? createdJson.id.trim() : "";
      const provisionedRaw =
        typeof createdJson.number === "string" ? createdJson.number : "";
      const provisionedNumber = normalizeVoipbinVirtualNumber(provisionedRaw);

      if (!provisionedNumber || !isValidProviderReferenceId(referenceId)) {
        return {
          allocated: false,
          status: "UNAVAILABLE",
          providerName: VOIPBIN_DISPLAY_NAME,
          reason:
            "Respons provisi VoIPBIN tidak menyertakan ID referensi atau nomor virtual +899 yang valid.",
        };
      }

      if (context.excludedNumbers?.has(provisionedNumber)) {
        continue;
      }

      return {
        allocated: true,
        e164Number: provisionedNumber,
        providerName: VOIPBIN_DISPLAY_NAME,
        providerReferenceId: referenceId,
        numberType: "TEMPORARY",
        exclusive: true,
        // WAJIB false: nomor +899 VoIPBIN tidak mendukung SMS dari jaringan seluler/PSTN biasa.
        inboundSmsSupported: false,
        pstnSmsCapable: false,
        costModel: "FREE",
        whatsappOfficialEvidenceVerified: false,
        whatsappEvidenceReference: null,
        numberPrefixType: "VOIPBIN_VIRTUAL",
        whatsappSupportStatusOverride: "NOT_SUPPORTED",
        labelOverride: VOIPBIN_VIRTUAL_LABEL,
        statusNoteOverride: VOIPBIN_VIRTUAL_LIMITATION_NOTE,
      };
    }

    return {
      allocated: false,
      status: "UNAVAILABLE",
      providerName: VOIPBIN_DISPLAY_NAME,
      reason:
        "Seluruh kandidat nomor virtual VoIPBIN (+899) sedang tidak tersedia atau sudah terpakai. Silakan coba lagi.",
      retryable: true,
      quotaExhausted: true,
    };
  }

  async releaseNumber(
    context: ReleaseNumberContext
  ): Promise<ReleaseNumberOutcome> {
    const accessKey = (context.voipbinAccessKey ?? "").trim();
    if (!accessKey) {
      return {
        released: false,
        reason: "VOIPBIN_ACCESS_KEY belum dikonfigurasi.",
      };
    }
    if (!isValidProviderReferenceId(context.providerReferenceId)) {
      return {
        released: false,
        reason: "ID referensi nomor VoIPBIN tidak valid.",
      };
    }
    const baseUrl = normalizeHttpsBaseUrl(
      context.voipbinBaseUrl,
      DEFAULT_VOIPBIN_BASE_URL
    );
    if (!baseUrl) {
      return {
        released: false,
        reason: "VOIPBIN_BASE_URL tidak valid.",
      };
    }

    const encodedId = encodeURIComponent(context.providerReferenceId.trim());
    const res = await this.callVoipbin(`${baseUrl}/numbers/${encodedId}`, accessKey, {
      method: "DELETE",
    });
    if (res.status >= 200 && res.status < 300) {
      return { released: true, reason: "Nomor virtual VoIPBIN lama berhasil dilepas." };
    }
    if (res.status === 404) {
      return { released: true, reason: "Nomor virtual VoIPBIN lama sudah tidak terdaftar." };
    }
    return {
      released: false,
      reason: `Gagal melepas nomor VoIPBIN lama (HTTP ${res.status}).`,
    };
  }
}
