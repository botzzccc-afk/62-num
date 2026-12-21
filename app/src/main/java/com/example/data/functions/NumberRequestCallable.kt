package com.example.data.functions

import com.example.data.model.RequestStatus
import com.example.data.model.WhatsappSupportStatus
import com.google.firebase.functions.FirebaseFunctionsException
import java.util.UUID

data class NumberRequestCallableResult(
    val requestId: String,
    val status: RequestStatus,
    val idempotentReplay: Boolean,
    val statusNote: String? = null,
    val numberId: String? = null,
    val whatsappEligible: Boolean = false,
    val whatsappSupportStatus: WhatsappSupportStatus = WhatsappSupportStatus.UNVERIFIED
)

/**
 * Helper murni untuk membuat requestId idempotent yang aman untuk dokumen Firestore,
 * mem-parsing hasil Firebase Callable Function `requestIndonesianNumber`, serta
 * memetakan kode error FirebaseFunctionsException ke pesan Bahasa Indonesia yang aman.
 */
object NumberRequestCallableHelper {
    const val FUNCTION_REQUEST_INDONESIAN_NUMBER = "requestIndonesianNumber"

    private val SAFE_REQUEST_ID_REGEX = Regex("^[a-zA-Z0-9_\\-]{1,128}$")

    fun generateRequestId(): String {
        val id = "req_${UUID.randomUUID().toString().replace("-", "")}"
        return id.take(128)
    }

    fun isValidRequestId(requestId: String): Boolean =
        SAFE_REQUEST_ID_REGEX.matches(requestId)

    /**
     * Mem-parsing respons callable secara ketat (fail-closed):
     * - Status tidak dikenal tidak pernah dianggap FULFILLED.
     * - Status FULFILLED tanpa numberId valid diturunkan ke UNAVAILABLE agar aplikasi
     *   tidak pernah mengklaim alokasi sukses tanpa bukti nomor nyata.
     */
    fun parseCallableResult(
        rawData: Any?,
        fallbackRequestId: String
    ): NumberRequestCallableResult {
        val map = rawData as? Map<*, *>
            ?: return NumberRequestCallableResult(
                requestId = fallbackRequestId,
                status = RequestStatus.UNAVAILABLE,
                idempotentReplay = false,
                statusNote = "Respons backend tidak valid. Tidak ada nomor dialokasikan."
            )

        val requestId = (map["requestId"] as? String)?.trim()
            ?.takeIf { it.isNotEmpty() } ?: fallbackRequestId
        val rawStatus = (map["status"] as? String)?.trim()?.uppercase()
        val idempotentReplay = map["idempotentReplay"] as? Boolean ?: false
        val serverNote = (map["statusNote"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val numberId = (map["numberId"] as? String)?.trim()?.takeIf { it.isNotEmpty() }
        val rawWaEligible = map["whatsappEligible"] as? Boolean ?: false
        val rawWaStatus = (map["whatsappSupportStatus"] as? String)?.trim()
        val parsedWaStatus = WhatsappSupportStatus.fromRaw(rawWaStatus)

        val parsedStatus = when (rawStatus) {
            RequestStatus.PROCESSING.name -> RequestStatus.PROCESSING
            RequestStatus.PENDING_PROVIDER.name -> RequestStatus.PENDING_PROVIDER
            RequestStatus.PROVIDER_NOT_CONFIGURED.name -> RequestStatus.PROVIDER_NOT_CONFIGURED
            RequestStatus.UNAVAILABLE.name -> RequestStatus.UNAVAILABLE
            RequestStatus.CANCELLED.name -> RequestStatus.CANCELLED
            RequestStatus.FULFILLED.name -> {
                if (numberId != null) RequestStatus.FULFILLED else RequestStatus.UNAVAILABLE
            }
            else -> RequestStatus.UNAVAILABLE
        }

        val resolvedNote = when {
            rawStatus == RequestStatus.FULFILLED.name && numberId == null ->
                "Respons backend belum menyertakan ID nomor nyata. Status diturunkan ke Belum Tersedia."
            serverNote != null -> serverNote
            parsedStatus == RequestStatus.PROVIDER_NOT_CONFIGURED ->
                "Layanan nomor belum dikonfigurasi. Belum ada penyedia resmi Indonesia (+62) yang aktif."
            parsedStatus == RequestStatus.PROCESSING ->
                "Permintaan sedang diproses di backend resmi."
            parsedStatus == RequestStatus.PENDING_PROVIDER ->
                "Permintaan menunggu ketersediaan penyedia resmi."
            parsedStatus == RequestStatus.UNAVAILABLE ->
                "Penyedia resmi saat ini belum dapat mengalokasikan nomor Indonesia (+62)."
            parsedStatus == RequestStatus.FULFILLED ->
                "Nomor resmi berhasil dialokasikan oleh penyedia backend."
            else -> null
        }

        // Klaim WhatsApp hanya diteruskan jika backend juga memverifikasi OFFICIAL_VERIFIED.
        val verifiedWhatsapp =
            rawWaEligible && parsedWaStatus == WhatsappSupportStatus.OFFICIAL_VERIFIED

        return NumberRequestCallableResult(
            requestId = requestId,
            status = parsedStatus,
            idempotentReplay = idempotentReplay,
            statusNote = resolvedNote,
            numberId = if (parsedStatus == RequestStatus.FULFILLED) numberId else null,
            whatsappEligible = verifiedWhatsapp,
            whatsappSupportStatus = if (verifiedWhatsapp) {
                WhatsappSupportStatus.OFFICIAL_VERIFIED
            } else {
                parsedWaStatus
            }
        )
    }

    fun formatStatusMessage(result: NumberRequestCallableResult): String {
        val replaySuffix = if (result.idempotentReplay) " (permintaan yang sama)" else ""
        return when (result.status) {
            RequestStatus.PROVIDER_NOT_CONFIGURED ->
                "Layanan nomor belum dikonfigurasi (PROVIDER_NOT_CONFIGURED). Belum ada penyedia resmi +62 yang aktif; tidak ada nomor simulasi dibuat."
            RequestStatus.PROCESSING ->
                "Permintaan sedang diproses di backend$replaySuffix. Status terbaru akan tampil real-time di Dashboard."
            RequestStatus.PENDING_PROVIDER ->
                "Permintaan tercatat dan menunggu penyedia resmi ($replaySuffix).".replace(" ()", "")
            RequestStatus.UNAVAILABLE ->
                result.statusNote
                    ?: "Layanan penyedia nomor +62 saat ini belum tersedia. Tidak ada nomor palsu dibuat."
            RequestStatus.CANCELLED ->
                "Permintaan nomor telah dibatalkan."
            RequestStatus.FULFILLED ->
                result.statusNote
                    ?: "Nomor virtual Indonesia (+62) resmi berhasil dialokasikan$replaySuffix."
        }
    }

    fun mapCallableErrorCode(
        codeName: String,
        serverMessage: String?,
        retryAfterSeconds: Long? = null
    ): String {
        val cleanServerMsg = serverMessage?.trim()?.takeIf { it.isNotEmpty() }
        return when (codeName) {
            "UNAUTHENTICATED" ->
                "Sesi login tidak valid atau belum aktif. Silakan masuk ulang dengan Google."
            "INVALID_ARGUMENT" ->
                cleanServerMsg ?: "Data permintaan nomor tidak valid. Periksa tujuan penggunaan."
            "PERMISSION_DENIED" ->
                "Akses ditolak oleh server. Pastikan Anda menggunakan akun pemilik permintaan."
            "RESOURCE_EXHAUSTED" -> {
                if (retryAfterSeconds != null && retryAfterSeconds > 0) {
                    "Terlalu banyak permintaan. Coba lagi dalam $retryAfterSeconds detik."
                } else {
                    cleanServerMsg ?: "Batas permintaan nomor tercapai. Tunggu beberapa saat."
                }
            }
            "NOT_FOUND" ->
                "Fungsi backend requestIndonesianNumber belum di-deploy di proyek Firebase ini."
            "FAILED_PRECONDITION" ->
                cleanServerMsg ?: "Alokasi ditolak karena syarat keamanan provider belum terpenuhi."
            "ALREADY_EXISTS" ->
                cleanServerMsg ?: "Nomor sudah terdaftar dan tidak dapat dialokasikan ganda."
            "DEADLINE_EXCEEDED" ->
                "Waktu tunggu koneksi ke backend habis. Permintaan aman untuk dicoba ulang."
            "UNAVAILABLE" ->
                cleanServerMsg ?: "Layanan backend sementara tidak dapat dijangkau. Coba lagi nanti."
            else ->
                cleanServerMsg ?: "Gagal memanggil fungsi permintaan nomor di backend."
        }
    }

    fun mapFunctionsException(exception: FirebaseFunctionsException): String {
        val detailsMap = exception.details as? Map<*, *>
        val retryAfter = (detailsMap?.get("retryAfterSeconds") as? Number)?.toLong()
        return mapCallableErrorCode(
            codeName = exception.code.name,
            serverMessage = exception.message,
            retryAfterSeconds = retryAfter
        )
    }
}
