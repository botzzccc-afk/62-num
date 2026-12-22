package com.example.data.model

import androidx.annotation.Keep
import com.google.firebase.Timestamp
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.ServerTimestamp

enum class NumberStatus(val labelId: String) {
    ACTIVE("Aktif"),
    INACTIVE("Tidak Aktif"),
    EXPIRED("Kedaluwarsa");

    companion object {
        fun fromRaw(raw: String?): NumberStatus =
            entries.firstOrNull { it.name == raw } ?: INACTIVE
    }
}

enum class NumberType(val labelId: String) {
    TEMPORARY("Sementara"),
    DEDICATED_RENTED("Sewa Eksklusif"),
    UNSUPPORTED("Tidak Didukung");

    companion object {
        fun fromRaw(raw: String?): NumberType =
            entries.firstOrNull { it.name == raw } ?: UNSUPPORTED
    }
}

enum class CostModel(val labelId: String) {
    FREE("Gratis"),
    PAID("Berbayar (Diblokir Otomatis)"),
    UNKNOWN("Belum Diketahui");

    companion object {
        fun fromRaw(raw: String?): CostModel =
            entries.firstOrNull { it.name == raw } ?: UNKNOWN
    }
}

enum class ReplacementStatus(val labelId: String) {
    REPLACEMENT_PENDING("REPLACEMENT_PENDING"),
    REPLACING("REPLACING"),
    REPLACED("REPLACED"),
    REPLACEMENT_FAILED("REPLACEMENT_FAILED");

    companion object {
        fun fromRaw(raw: String?): ReplacementStatus? =
            entries.firstOrNull { it.name == raw }
    }
}

enum class PreferredNumberType(val labelId: String, val subtitleId: String) {
    PERMANENT_FREE(
        labelId = "Gratis & Permanen (+62)",
        subtitleId = "Syarat utama — saat ini belum ada penyedia resmi yang memenuhi"
    ),
    EXCLUSIVE_DEDICATED(
        labelId = "Eksklusif Dedicated Resmi (+62)",
        subtitleId = "Siap disambungkan ke kontrak adapter provider resmi di backend (belum terkonfigurasi)"
    );

    companion object {
        fun fromRaw(raw: String?): PreferredNumberType =
            entries.firstOrNull { it.name == raw } ?: PERMANENT_FREE
    }
}

enum class RequestStatus(val labelId: String) {
    PENDING_PROVIDER("Menunggu Penyedia"),
    PROCESSING("Sedang Diproses"),
    PROVIDER_NOT_CONFIGURED("PROVIDER_NOT_CONFIGURED"),
    UNAVAILABLE("Belum Tersedia"),
    CANCELLED("Dibatalkan"),
    FULFILLED("Teralokasi");

    companion object {
        fun fromRaw(raw: String?): RequestStatus =
            entries.firstOrNull { it.name == raw } ?: PENDING_PROVIDER
    }
}

enum class PrivacyEventType(val labelId: String) {
    LOGIN("Login Akun"),
    PRIVACY_UPDATED("Privasi Diperbarui"),
    NUMBER_REQUESTED("Permintaan Nomor"),
    REQUEST_CANCELLED("Permintaan Dibatalkan"),
    HISTORY_CLEARED("Riwayat Dibersihkan"),
    SMS_DELETED("SMS Dihapus"),
    ADAPTER_CHECKED("Cek Adapter"),
    NUMBER_REPLACED("Nomor Diganti"),
    REPLACEMENT_PENDING("Pergantian Tertunda"),
    REPLACEMENT_FAILED("Pergantian Gagal");

    companion object {
        fun fromRaw(raw: String?): PrivacyEventType =
            entries.firstOrNull { it.name == raw } ?: PRIVACY_UPDATED
    }
}

@Keep
@IgnoreExtraProperties
data class UserProfile(
    @DocumentId val id: String = "",
    val userId: String = "",
    val displayName: String = "",
    val email: String = "",
    val photoUrl: String? = null,
    val maskOtpByDefault: Boolean = true,
    val maskNumbersOnDashboard: Boolean = false,
    val hideMessagePreview: Boolean = true,
    val autoDeleteDays: Long = 30L,
    val otpHighlightEnabled: Boolean = true,
    val privacyAuditEnabled: Boolean = true,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

enum class WhatsappSupportStatus(val labelId: String) {
    UNVERIFIED("Belum Terverifikasi"),
    NOT_SUPPORTED("Tidak Didukung"),
    OFFICIAL_VERIFIED("Terverifikasi Resmi");

    companion object {
        fun fromRaw(raw: String?): WhatsappSupportStatus =
            entries.firstOrNull { it.name == raw } ?: UNVERIFIED
    }
}

@Keep
@IgnoreExtraProperties
data class VirtualNumber(
    @DocumentId val id: String = "",
    val userId: String = "",
    val e164Number: String = "",
    val providerKey: String = "",
    val providerName: String = "",
    val numberType: String = NumberType.UNSUPPORTED.name,
    val status: String = NumberStatus.INACTIVE.name,
    val exclusive: Boolean = false,
    val inboundSmsSupported: Boolean = false,
    val whatsappEligible: Boolean = false,
    val whatsappSupportStatus: String = WhatsappSupportStatus.UNVERIFIED.name,
    val whatsappEvidenceReference: String? = null,
    val label: String = "",
    val costModel: String = CostModel.UNKNOWN.name,
    val pstnSmsCapable: Boolean = false,
    val replacementStatus: String? = null,
    val replacementNote: String? = null,
    val replacedByNumberId: String? = null,
    val replacesNumberId: String? = null,
    val autoReplaceEnabled: Boolean = true,
    val expiresAt: Timestamp? = null,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
) {
    val parsedStatus: NumberStatus get() = NumberStatus.fromRaw(status)
    val parsedType: NumberType get() = NumberType.fromRaw(numberType)
    val parsedCostModel: CostModel get() = CostModel.fromRaw(costModel)
    val parsedReplacementStatus: ReplacementStatus? get() = ReplacementStatus.fromRaw(replacementStatus)
    val parsedWhatsappStatus: WhatsappSupportStatus
        get() = WhatsappSupportStatus.fromRaw(whatsappSupportStatus)
}

@Keep
@IgnoreExtraProperties
data class NumberReplacementJob(
    val id: String = "",
    val userId: String = "",
    val oldNumberId: String = "",
    val newNumberId: String? = null,
    val status: String = ReplacementStatus.REPLACEMENT_PENDING.name,
    val reason: String = "EXPIRING_SOON",
    val preferredProviderKey: String? = null,
    val attempts: Long = 0L,
    val maxAttempts: Long = 5L,
    val nextRetryAt: Timestamp? = null,
    val statusNote: String? = null,
    val oldNumberReleased: Boolean = false,
    val createdAt: Timestamp? = null,
    val updatedAt: Timestamp? = null
) {
    val parsedStatus: ReplacementStatus
        get() = ReplacementStatus.fromRaw(status) ?: ReplacementStatus.REPLACEMENT_PENDING
}

@Keep
@IgnoreExtraProperties
data class AppNotification(
    val id: String = "",
    val userId: String = "",
    val kind: String = "REPLACEMENT_PENDING",
    val title: String = "",
    val body: String = "",
    val relatedNumberId: String? = null,
    val jobId: String? = null,
    val read: Boolean = false,
    val createdAt: Timestamp? = null,
    val readAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class NumberRequest(
    @DocumentId val id: String = "",
    val userId: String = "",
    val countryCode: String = "+62",
    val preferredType: String = PreferredNumberType.PERMANENT_FREE.name,
    val purpose: String = "",
    val providerKey: String = "none_configured",
    val status: String = RequestStatus.PENDING_PROVIDER.name,
    val statusNote: String? = null,
    val allocatedNumberId: String? = null,
    val processingAttempt: Long = 0L,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
) {
    val parsedStatus: RequestStatus get() = RequestStatus.fromRaw(status)
    val parsedPreferredType: PreferredNumberType get() = PreferredNumberType.fromRaw(preferredType)
}

@Keep
@IgnoreExtraProperties
data class SmsMessage(
    @DocumentId val id: String = "",
    val userId: String = "",
    val virtualNumberId: String = "",
    val recipientNumber: String = "",
    val sender: String = "",
    val body: String = "",
    val detectedOtp: String? = null,
    val hasOtp: Boolean = false,
    val read: Boolean = false,
    val archived: Boolean = false,
    val pinned: Boolean = false,
    val providerMessageId: String = "",
    val receivedAt: Timestamp? = null,
    @ServerTimestamp val createdAt: Timestamp? = null,
    @ServerTimestamp val updatedAt: Timestamp? = null
)

@Keep
@IgnoreExtraProperties
data class PrivacyAuditLog(
    @DocumentId val id: String = "",
    val userId: String = "",
    val eventType: String = PrivacyEventType.PRIVACY_UPDATED.name,
    val summary: String = "",
    @ServerTimestamp val createdAt: Timestamp? = null
) {
    val parsedEventType: PrivacyEventType get() = PrivacyEventType.fromRaw(eventType)
}
