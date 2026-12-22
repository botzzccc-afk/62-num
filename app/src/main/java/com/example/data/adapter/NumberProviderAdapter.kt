package com.example.data.adapter

enum class AdapterEligibility {
    PROVIDER_NOT_CONFIGURED,
    CONTRACT_UNBOUND,
    VIRTUAL_NON_SMS,
    REJECTED_POLICY
}

data class ProviderAdapterInfo(
    val key: String,
    val name: String,
    val countrySupport: String,
    val pricingModel: String,
    val ownershipType: String,
    val exclusive: Boolean,
    val canAllocateDedicated: Boolean,
    val inboundSmsSupported: Boolean,
    val supportsExternalSms: Boolean,
    val supportsInboundSmsWebhook: Boolean,
    val freeQuotaLabel: String,
    val supportsNumberRelease: Boolean,
    val webhookSignatureSupported: Boolean,
    val eligibleForAutoReplacement: Boolean,
    val whatsappOfficialProof: Boolean,
    val eligibility: AdapterEligibility,
    val statusLabel: String,
    val detailNote: String,
    val requiredBackendSecrets: List<String>
)

/**
 * Kontrak adapter multi-provider yang sinkron 1:1 dengan
 * backend/cloudflare/src/adapters.ts dan voipbinAdapter.ts.
 * Seluruh API key dan Access Key WAJIB berada di Cloudflare Workers Secrets.
 */
object NumberProviderRegistry {
    const val ACTIVE_ADAPTER_KEY = "none_configured"
    const val VOIPBIN_ADAPTER_KEY = "voipbin"
    const val OFFICIAL_DEDICATED_ADAPTER_KEY = "official_dedicated_adapter"
    const val PROVIDER_STATUS_CODE = "PROVIDER_NOT_CONFIGURED"
    const val IS_FREE_PERMANENT_AVAILABLE = false

    val providers: List<ProviderAdapterInfo> = listOf(
        ProviderAdapterInfo(
            key = ACTIVE_ADAPTER_KEY,
            name = "Penyedia Gratis Permanen (+62)",
            countrySupport = "Indonesia (+62)",
            pricingModel = "Gratis",
            ownershipType = "Permanen (Syarat Utama)",
            exclusive = true,
            canAllocateDedicated = false,
            inboundSmsSupported = false,
            supportsExternalSms = false,
            supportsInboundSmsWebhook = false,
            freeQuotaLabel = "0 (Belum aktif)",
            supportsNumberRelease = false,
            webhookSignatureSupported = false,
            eligibleForAutoReplacement = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.PROVIDER_NOT_CONFIGURED,
            statusLabel = PROVIDER_STATUS_CODE,
            detailNote = "Belum tersedia penyedia resmi Indonesia (+62) yang memenuhi syarat gratis, permanen, eksklusif, dan mendukung SMS seluler/PSTN masuk melalui webhook resmi.",
            requiredBackendSecrets = listOf("PROVIDER_ADAPTER=none_configured")
        ),
        ProviderAdapterInfo(
            key = VOIPBIN_ADAPTER_KEY,
            name = "VoIPBIN (Virtual +899 • Non-SMS Seluler)",
            countrySupport = "Virtual Internal (+899)",
            pricingModel = "Gratis",
            ownershipType = "Sementara & Eksklusif",
            exclusive = true,
            canAllocateDedicated = true,
            inboundSmsSupported = false,
            supportsExternalSms = false,
            supportsInboundSmsWebhook = false,
            freeQuotaLabel = "Sesuai akun VoIPBIN",
            supportsNumberRelease = true,
            webhookSignatureSupported = false,
            eligibleForAutoReplacement = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.VIRTUAL_NON_SMS,
            statusLabel = "NON-SMS SELULER",
            detailNote = "Secret VOIPBIN_ACCESS_KEY hanya tersimpan di Cloudflare Secrets. Nomor +899 adalah nomor virtual/pengujian internal VoIPBIN dan TIDAK dapat menerima SMS/OTP dari jaringan seluler/PSTN maupun WhatsApp, sehingga tidak dipakai untuk auto-replacement +62.",
            requiredBackendSecrets = listOf("VOIPBIN_ACCESS_KEY")
        ),
        ProviderAdapterInfo(
            key = OFFICIAL_DEDICATED_ADAPTER_KEY,
            name = "Adapter Penyedia Dedicated Resmi (Belum Terikat)",
            countrySupport = "Indonesia (+62) sesuai regulasi resmi",
            pricingModel = "Sesuai kontrak resmi (Diblokir otomatis jika berbayar)",
            ownershipType = "Eksklusif (Dedicated / Sewa Resmi)",
            exclusive = true,
            canAllocateDedicated = true,
            inboundSmsSupported = false,
            supportsExternalSms = false,
            supportsInboundSmsWebhook = false,
            freeQuotaLabel = "Belum terkonfigurasi",
            supportsNumberRelease = false,
            webhookSignatureSupported = false,
            eligibleForAutoReplacement = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.CONTRACT_UNBOUND,
            statusLabel = PROVIDER_STATUS_CODE,
            detailNote = "Kontrak modular di backend/cloudflare/src/adapters.ts siap diikat ke API penyedia resmi oleh operator. Aturan biaya memblokir pembelian/aktivasi berbayar otomatis.",
            requiredBackendSecrets = listOf(
                "PROVIDER_API_KEY",
                "PROVIDER_API_SECRET",
                "PROVIDER_WEBHOOK_TOKEN",
                "PROVIDER_WEBHOOK_SIGNING_SECRET"
            )
        ),
        ProviderAdapterInfo(
            key = "public_sms_rejected",
            name = "Situs SMS Publik Gratis",
            countrySupport = "Acak / Publik",
            pricingModel = "Gratis (bersama)",
            ownershipType = "Sementara & Publik",
            exclusive = false,
            canAllocateDedicated = false,
            inboundSmsSupported = false,
            supportsExternalSms = false,
            supportsInboundSmsWebhook = false,
            freeQuotaLabel = "Ditolak kebijakan",
            supportsNumberRelease = false,
            webhookSignatureSupported = false,
            eligibleForAutoReplacement = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.REJECTED_POLICY,
            statusLabel = "Ditolak Demi Privasi",
            detailNote = "Tidak diintegrasikan karena SMS terbaca pengguna lain, melanggar syarat eksklusivitas, dan tidak aman untuk akun pribadi maupun WhatsApp.",
            requiredBackendSecrets = emptyList()
        )
    )
}
