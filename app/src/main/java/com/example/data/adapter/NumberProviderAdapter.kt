package com.example.data.adapter

enum class AdapterEligibility {
    PROVIDER_NOT_CONFIGURED,
    CONTRACT_UNBOUND,
    REJECTED_POLICY
}

data class ProviderAdapterInfo(
    val key: String,
    val name: String,
    val countrySupport: String,
    val pricingModel: String,
    val ownershipType: String,
    val exclusive: Boolean,
    val inboundSmsSupported: Boolean,
    val whatsappOfficialProof: Boolean,
    val eligibility: AdapterEligibility,
    val statusLabel: String,
    val detailNote: String,
    val requiredBackendSecrets: List<String>
)

/**
 * Kontrak adapter penyedia nomor Indonesia (+62) yang sinkron 1:1 dengan
 * backend/cloudflare/src/adapters.ts (dan backend lama backend/functions/src/adapters.ts).
 * Seluruh pemanggilan API penyedia dan API key WAJIB berada di Cloudflare Workers Secrets.
 * Aplikasi klien tidak menyimpan kunci API, tidak mengarang provider, dan tidak membuat nomor palsu.
 */
object NumberProviderRegistry {
    const val ACTIVE_ADAPTER_KEY = "none_configured"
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
            inboundSmsSupported = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.PROVIDER_NOT_CONFIGURED,
            statusLabel = PROVIDER_STATUS_CODE,
            detailNote = "Belum tersedia penyedia resmi Indonesia (+62) yang memenuhi syarat gratis, permanen, eksklusif, dan mendukung SMS masuk melalui API resmi.",
            requiredBackendSecrets = listOf("PROVIDER_ADAPTER=none_configured")
        ),
        ProviderAdapterInfo(
            key = OFFICIAL_DEDICATED_ADAPTER_KEY,
            name = "Adapter Penyedia Dedicated Resmi (Belum Terikat)",
            countrySupport = "Indonesia (+62) sesuai regulasi resmi",
            pricingModel = "Sesuai kontrak resmi penyedia",
            ownershipType = "Eksklusif (Dedicated / Sewa Resmi)",
            exclusive = true,
            inboundSmsSupported = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.CONTRACT_UNBOUND,
            statusLabel = PROVIDER_STATUS_CODE,
            detailNote = "Kontrak modular di backend/cloudflare/src/adapters.ts siap diikat ke API penyedia resmi oleh operator. Belum ada endpoint API atau kredensial aktif.",
            requiredBackendSecrets = listOf(
                "PROVIDER_API_KEY",
                "PROVIDER_API_SECRET",
                "PROVIDER_WEBHOOK_TOKEN"
            )
        ),
        ProviderAdapterInfo(
            key = "public_sms_rejected",
            name = "Situs SMS Publik Gratis",
            countrySupport = "Acak / Publik",
            pricingModel = "Gratis (bersama)",
            ownershipType = "Sementara & Publik",
            exclusive = false,
            inboundSmsSupported = false,
            whatsappOfficialProof = false,
            eligibility = AdapterEligibility.REJECTED_POLICY,
            statusLabel = "Ditolak Demi Privasi",
            detailNote = "Tidak diintegrasikan karena SMS terbaca pengguna lain, melanggar syarat eksklusivitas, dan tidak aman untuk akun pribadi maupun WhatsApp.",
            requiredBackendSecrets = emptyList()
        )
    )
}
