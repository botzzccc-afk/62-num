package com.example.data.worker

import android.util.Log
import com.example.data.functions.NumberRequestCallableHelper
import com.example.data.functions.NumberRequestCallableResult
import com.example.data.model.AppNotification
import com.example.data.model.NumberReplacementJob
import com.example.data.model.NumberRequest
import com.example.data.model.PreferredNumberType
import com.example.data.model.PrivacyAuditLog
import com.example.data.model.PrivacyEventType
import com.example.data.model.SmsMessage
import com.example.data.model.UserProfile
import com.example.data.model.VirtualNumber
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Date

data class WorkerBootstrapData(
    val profile: UserProfile,
    val virtualNumbers: List<VirtualNumber>,
    val numberRequests: List<NumberRequest>,
    val messages: List<SmsMessage>,
    val privacyLogs: List<PrivacyAuditLog>,
    val replacementJobs: List<NumberReplacementJob> = emptyList(),
    val notifications: List<AppNotification> = emptyList()
)

data class ReplacementTriggerResult(
    val status: String,
    val newNumberId: String?,
    val statusNote: String
)

class WorkerApiException(
    val statusCode: Int,
    override val message: String,
    val retryAfterSeconds: Long? = null,
    val code: String? = null
) : IOException(message)

/**
 * Helper murni (mudah diuji unit test JVM) untuk memvalidasi URL HTTPS Worker,
 * menyusun header Authorization Bearer, dan memetakan status HTTP ke pesan aman.
 */
object WorkerConfigHelper {
    const val ERROR_WORKER_NOT_CONFIGURED =
        "WORKER_BASE_URL belum dikonfigurasi. Deploy backend/cloudflare ke Cloudflare Workers Free lalu isi URL HTTPS Worker di Secrets."

    fun normalizeWorkerBaseUrl(raw: String?): String? {
        val trimmed = raw?.trim()?.trimEnd('/') ?: return null
        if (trimmed.isEmpty()) return null
        if (trimmed.contains("REPLACE_WITH", ignoreCase = true)) return null
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase()
            val host = uri.host?.lowercase()
            // Wajib HTTPS agar Firebase ID Token tidak pernah dikirim lewat plaintext HTTP.
            if (scheme != "https" || host.isNullOrBlank()) null
            else trimmed
        } catch (_: Exception) {
            null
        }
    }

    fun buildAuthorizationHeader(idToken: String): String {
        val clean = idToken.trim()
        require(clean.isNotEmpty()) { "Firebase ID Token kosong." }
        return "Bearer $clean"
    }

    fun mapHttpError(
        statusCode: Int,
        serverMessage: String?,
        retryAfterSeconds: Long? = null
    ): String {
        val cleanMsg = serverMessage?.trim()?.takeIf { it.isNotEmpty() }
        return when (statusCode) {
            400 -> cleanMsg ?: "Data permintaan tidak valid."
            401 -> "Sesi login Firebase tidak valid atau kedaluwarsa. Silakan masuk ulang dengan Google."
            403 -> cleanMsg ?: "Akses ditolak oleh Cloudflare Worker."
            404 -> cleanMsg ?: "Data atau endpoint Worker tidak ditemukan."
            409 -> cleanMsg ?: "Terjadi konflik status atau nomor sudah terdaftar."
            412 -> cleanMsg ?: "Validasi keamanan provider belum terpenuhi."
            415 -> "Format request tidak didukung oleh server (wajib application/json)."
            429 -> {
                if (retryAfterSeconds != null && retryAfterSeconds > 0) {
                    "Terlalu banyak permintaan. Coba lagi dalam $retryAfterSeconds detik."
                } else {
                    cleanMsg ?: "Batas permintaan tercapai. Tunggu beberapa saat."
                }
            }
            503 -> cleanMsg ?: "Layanan backend Worker sementara tidak tersedia. Permintaan aman dicoba ulang."
            else -> cleanMsg ?: "Gagal terhubung ke Cloudflare Worker (HTTP $statusCode)."
        }
    }

    fun isRetryableRequestFailure(statusCode: Int): Boolean =
        statusCode == 503 || statusCode == 502 || statusCode == 504
}

/**
 * Klien HTTPS ringan menuju backend Cloudflare Workers + D1.
 * - Menggunakan HttpURLConnection bawaan Android (tanpa dependency tambahan).
 * - Mengirim Firebase ID Token di header Authorization: Bearer <token>.
 * - Tidak menggunakan Firebase Admin SDK maupun service account key.
 * - Tidak pernah mengirim userId di payload request — UID diverifikasi murni oleh Worker.
 */
class WorkerApiClient(
    private val auth: FirebaseAuth,
    rawBaseUrl: String,
    private val connectTimeoutMs: Int = 10_000,
    private val readTimeoutMs: Int = 15_000
) {
    private val baseUrl: String? = WorkerConfigHelper.normalizeWorkerBaseUrl(rawBaseUrl)

    val isConfigured: Boolean
        get() = baseUrl != null

    fun requireBaseUrl(): String =
        baseUrl ?: throw IllegalStateException(WorkerConfigHelper.ERROR_WORKER_NOT_CONFIGURED)

    private suspend fun executeAuthenticated(
        method: String,
        path: String,
        jsonBody: JSONObject? = null,
        forceRefreshToken: Boolean = false
    ): String {
        val urlBase = requireBaseUrl()
        val currentUser = auth.currentUser
            ?: throw IllegalStateException("Sesi login belum aktif. Silakan masuk dengan Google terlebih dahulu.")

        val idToken = currentUser.getIdToken(forceRefreshToken).await()?.token
            ?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("Gagal mengambil Firebase ID Token. Silakan login ulang.")

        val (statusCode, responseBody) = withContext(Dispatchers.IO) {
            performHttpsRequest(
                urlString = "$urlBase$path",
                method = method,
                authHeader = WorkerConfigHelper.buildAuthorizationHeader(idToken),
                bodyText = jsonBody?.toString()
            )
        }

        // Jika token baru kedaluwarsa di sisi server, coba segarkan token sekali saja.
        if (statusCode == 401 && !forceRefreshToken) {
            return executeAuthenticated(
                method = method,
                path = path,
                jsonBody = jsonBody,
                forceRefreshToken = true
            )
        }

        if (statusCode !in 200..299) {
            val errorInfo = parseErrorPayload(responseBody)
            val message = WorkerConfigHelper.mapHttpError(
                statusCode = statusCode,
                serverMessage = errorInfo.first,
                retryAfterSeconds = errorInfo.second
            )
            Log.w("WorkerApiClient", "$method $path gagal [HTTP $statusCode]")
            throw WorkerApiException(
                statusCode = statusCode,
                message = message,
                retryAfterSeconds = errorInfo.second,
                code = errorInfo.third
            )
        }

        return responseBody
    }

    private fun performHttpsRequest(
        urlString: String,
        method: String,
        authHeader: String,
        bodyText: String?
    ): Pair<Int, String> {
        val url = URL(urlString)
        check(url.protocol.equals("https", ignoreCase = true)) {
            "Koneksi ke Cloudflare Worker wajib menggunakan HTTPS."
        }
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = method
            instanceFollowRedirects = false
            connectTimeout = connectTimeoutMs
            readTimeout = readTimeoutMs
            useCaches = false
            setRequestProperty("Authorization", authHeader)
            setRequestProperty("Accept", "application/json")
            if (bodyText != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        return try {
            if (bodyText != null) {
                val bytes = bodyText.toByteArray(StandardCharsets.UTF_8)
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
            }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader(StandardCharsets.UTF_8)?.use { it.readText() }.orEmpty()
            code to text
        } finally {
            conn.disconnect()
        }
    }

    suspend fun fetchBootstrap(): WorkerBootstrapData {
        val raw = executeAuthenticated("GET", "/api/bootstrap")
        return parseBootstrapJson(JSONObject(raw))
    }

    suspend fun ensureUserProfile(): UserProfile {
        val raw = executeAuthenticated("POST", "/api/me", JSONObject())
        return parseProfileJson(JSONObject(raw).getJSONObject("profile"))
    }

    suspend fun updatePrivacySettings(
        maskOtpByDefault: Boolean,
        maskNumbersOnDashboard: Boolean,
        hideMessagePreview: Boolean,
        autoDeleteDays: Long,
        otpHighlightEnabled: Boolean,
        privacyAuditEnabled: Boolean
    ): UserProfile {
        val payload = JSONObject().apply {
            put("maskOtpByDefault", maskOtpByDefault)
            put("maskNumbersOnDashboard", maskNumbersOnDashboard)
            put("hideMessagePreview", hideMessagePreview)
            put("autoDeleteDays", autoDeleteDays)
            put("otpHighlightEnabled", otpHighlightEnabled)
            put("privacyAuditEnabled", privacyAuditEnabled)
        }
        val raw = executeAuthenticated("PUT", "/api/me/privacy", payload)
        return parseProfileJson(JSONObject(raw).getJSONObject("profile"))
    }

    suspend fun requestIndonesianNumber(
        requestId: String,
        preferredType: PreferredNumberType,
        purpose: String,
        providerKey: String
    ): NumberRequestCallableResult {
        // Jangan pernah mengirim userId di body — Worker mengekstrak UID dari token terverifikasi.
        val payload = JSONObject().apply {
            put("requestId", requestId)
            put("preferredType", preferredType.name)
            put("purpose", purpose)
            put("providerKey", providerKey)
        }
        val raw = executeAuthenticated("POST", "/requestIndonesianNumber", payload)
        val map = jsonObjectToMap(JSONObject(raw))
        return NumberRequestCallableHelper.parseCallableResult(
            rawData = map,
            fallbackRequestId = requestId
        )
    }

    suspend fun cancelNumberRequest(requestId: String) {
        val encoded = URLEncoder.encode(requestId, StandardCharsets.UTF_8.name())
        executeAuthenticated("POST", "/api/requests/$encoded/cancel", JSONObject())
    }

    suspend fun updateMessageFlags(
        messageId: String,
        read: Boolean,
        archived: Boolean,
        pinned: Boolean
    ) {
        val encoded = URLEncoder.encode(messageId, StandardCharsets.UTF_8.name())
        val payload = JSONObject().apply {
            put("read", read)
            put("archived", archived)
            put("pinned", pinned)
        }
        executeAuthenticated("PATCH", "/api/messages/$encoded/flags", payload)
    }

    suspend fun deleteMessage(messageId: String) {
        val encoded = URLEncoder.encode(messageId, StandardCharsets.UTF_8.name())
        executeAuthenticated("DELETE", "/api/messages/$encoded")
    }

    suspend fun clearArchivedMessages() {
        executeAuthenticated("DELETE", "/api/messages/archived")
    }

    suspend fun clearPrivacyLogs() {
        executeAuthenticated("DELETE", "/api/privacy-logs")
    }

    suspend fun appendAuditEvent(eventType: PrivacyEventType, summary: String) {
        val payload = JSONObject().apply {
            put("eventType", eventType.name)
            put("summary", summary.trim().take(160))
        }
        executeAuthenticated("POST", "/api/privacy-logs", payload)
    }

    suspend fun setNumberAutoReplace(numberId: String, enabled: Boolean) {
        val encoded = URLEncoder.encode(numberId, StandardCharsets.UTF_8.name())
        val payload = JSONObject().apply { put("enabled", enabled) }
        executeAuthenticated("POST", "/api/numbers/$encoded/auto-replace", payload)
    }

    suspend fun requestNumberReplacement(numberId: String): ReplacementTriggerResult {
        val encoded = URLEncoder.encode(numberId, StandardCharsets.UTF_8.name())
        val raw = executeAuthenticated("POST", "/api/numbers/$encoded/request-replacement", JSONObject())
        val obj = JSONObject(raw)
        return ReplacementTriggerResult(
            status = obj.optString("status", "REPLACEMENT_PENDING"),
            newNumberId = obj.optString("newNumberId").takeIf { it.isNotBlank() && it != "null" },
            statusNote = obj.optString("statusNote").ifBlank { "Pemeriksaan nomor pengganti selesai dijadwalkan." }
        )
    }

    suspend fun markNotificationRead(notificationId: String) {
        val encoded = URLEncoder.encode(notificationId, StandardCharsets.UTF_8.name())
        executeAuthenticated("POST", "/api/notifications/$encoded/read", JSONObject())
    }

    suspend fun markAllNotificationsRead() {
        executeAuthenticated("POST", "/api/notifications/read-all", JSONObject())
    }

    private fun parseErrorPayload(raw: String): Triple<String?, Long?, String?> {
        if (raw.isBlank()) return Triple(null, null, null)
        return try {
            val obj = JSONObject(raw)
            val msg = obj.optString("error").takeIf { it.isNotBlank() }
            val retryAfter = if (obj.has("retryAfterSeconds") && !obj.isNull("retryAfterSeconds")) {
                obj.optLong("retryAfterSeconds")
            } else {
                null
            }
            val code = obj.optString("code").takeIf { it.isNotBlank() }
            Triple(msg, retryAfter, code)
        } catch (_: Exception) {
            Triple(null, null, null)
        }
    }

    private fun parseBootstrapJson(obj: JSONObject): WorkerBootstrapData {
        val profile = parseProfileJson(obj.getJSONObject("profile"))
        val numbers = parseArray(obj.optJSONArray("virtualNumbers")) { parseVirtualNumberJson(it) }
        val requests = parseArray(obj.optJSONArray("numberRequests")) { parseNumberRequestJson(it) }
        val messages = parseArray(obj.optJSONArray("messages")) { parseSmsMessageJson(it) }
        val logs = parseArray(obj.optJSONArray("privacyLogs")) { parsePrivacyLogJson(it) }
        val replacementJobs = parseArray(obj.optJSONArray("replacementJobs")) { parseReplacementJobJson(it) }
        val notifications = parseArray(obj.optJSONArray("notifications")) { parseNotificationJson(it) }
        return WorkerBootstrapData(
            profile = profile,
            virtualNumbers = numbers,
            numberRequests = requests,
            messages = messages,
            privacyLogs = logs,
            replacementJobs = replacementJobs,
            notifications = notifications
        )
    }

    private fun <T> parseArray(arr: JSONArray?, mapper: (JSONObject) -> T): List<T> {
        if (arr == null) return emptyList()
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                add(mapper(item))
            }
        }
    }

    private fun millisToTimestamp(ms: Long): Timestamp? =
        if (ms > 0L) Timestamp(Date(ms)) else null

    private fun parseProfileJson(obj: JSONObject): UserProfile = UserProfile(
        id = obj.optString("userId"),
        userId = obj.optString("userId"),
        displayName = obj.optString("displayName"),
        email = obj.optString("email"),
        photoUrl = obj.optString("photoUrl").takeIf { it.isNotBlank() && it != "null" },
        maskOtpByDefault = obj.optBoolean("maskOtpByDefault", true),
        maskNumbersOnDashboard = obj.optBoolean("maskNumbersOnDashboard", false),
        hideMessagePreview = obj.optBoolean("hideMessagePreview", true),
        autoDeleteDays = obj.optLong("autoDeleteDays", 30L),
        otpHighlightEnabled = obj.optBoolean("otpHighlightEnabled", true),
        privacyAuditEnabled = obj.optBoolean("privacyAuditEnabled", true),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        updatedAt = millisToTimestamp(obj.optLong("updatedAtMs", 0L))
    )

    private fun parseVirtualNumberJson(obj: JSONObject): VirtualNumber = VirtualNumber(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        e164Number = obj.optString("e164Number"),
        providerKey = obj.optString("providerKey"),
        providerName = obj.optString("providerName"),
        numberType = obj.optString("numberType", "UNSUPPORTED"),
        status = obj.optString("status", "INACTIVE"),
        exclusive = obj.optBoolean("exclusive", false),
        inboundSmsSupported = obj.optBoolean("inboundSmsSupported", false),
        whatsappEligible = obj.optBoolean("whatsappEligible", false),
        whatsappSupportStatus = obj.optString("whatsappSupportStatus", "UNVERIFIED"),
        whatsappEvidenceReference = obj.optString("whatsappEvidenceReference")
            .takeIf { it.isNotBlank() && it != "null" },
        label = obj.optString("label"),
        costModel = obj.optString("costModel", "UNKNOWN"),
        pstnSmsCapable = obj.optBoolean("pstnSmsCapable", false),
        replacementStatus = obj.optString("replacementStatus")
            .takeIf { it.isNotBlank() && it != "null" },
        replacementNote = obj.optString("replacementNote")
            .takeIf { it.isNotBlank() && it != "null" },
        replacedByNumberId = obj.optString("replacedByNumberId")
            .takeIf { it.isNotBlank() && it != "null" },
        replacesNumberId = obj.optString("replacesNumberId")
            .takeIf { it.isNotBlank() && it != "null" },
        autoReplaceEnabled = obj.optBoolean("autoReplaceEnabled", true),
        expiresAt = if (obj.has("expiresAtMs") && !obj.isNull("expiresAtMs")) {
            millisToTimestamp(obj.optLong("expiresAtMs", 0L))
        } else {
            null
        },
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        updatedAt = millisToTimestamp(obj.optLong("updatedAtMs", 0L))
    )

    private fun parseReplacementJobJson(obj: JSONObject): NumberReplacementJob = NumberReplacementJob(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        oldNumberId = obj.optString("oldNumberId"),
        newNumberId = obj.optString("newNumberId").takeIf { it.isNotBlank() && it != "null" },
        status = obj.optString("status", "REPLACEMENT_PENDING"),
        reason = obj.optString("reason", "EXPIRING_SOON"),
        preferredProviderKey = obj.optString("preferredProviderKey")
            .takeIf { it.isNotBlank() && it != "null" },
        attempts = obj.optLong("attempts", 0L),
        maxAttempts = obj.optLong("maxAttempts", 5L),
        nextRetryAt = if (obj.has("nextRetryAtMs") && !obj.isNull("nextRetryAtMs")) {
            millisToTimestamp(obj.optLong("nextRetryAtMs", 0L))
        } else {
            null
        },
        statusNote = obj.optString("statusNote").takeIf { it.isNotBlank() && it != "null" },
        oldNumberReleased = obj.optBoolean("oldNumberReleased", false),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        updatedAt = millisToTimestamp(obj.optLong("updatedAtMs", 0L))
    )

    private fun parseNotificationJson(obj: JSONObject): AppNotification = AppNotification(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        kind = obj.optString("kind", "REPLACEMENT_PENDING"),
        title = obj.optString("title"),
        body = obj.optString("body"),
        relatedNumberId = obj.optString("relatedNumberId")
            .takeIf { it.isNotBlank() && it != "null" },
        jobId = obj.optString("jobId").takeIf { it.isNotBlank() && it != "null" },
        read = obj.optBoolean("read", false),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        readAt = if (obj.has("readAtMs") && !obj.isNull("readAtMs")) {
            millisToTimestamp(obj.optLong("readAtMs", 0L))
        } else {
            null
        }
    )

    private fun parseNumberRequestJson(obj: JSONObject): NumberRequest = NumberRequest(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        countryCode = obj.optString("countryCode", "+62"),
        preferredType = obj.optString("preferredType", PreferredNumberType.PERMANENT_FREE.name),
        purpose = obj.optString("purpose"),
        providerKey = obj.optString("providerKey", "none_configured"),
        status = obj.optString("status", "PENDING_PROVIDER"),
        statusNote = obj.optString("statusNote").takeIf { it.isNotBlank() && it != "null" },
        allocatedNumberId = obj.optString("allocatedNumberId")
            .takeIf { it.isNotBlank() && it != "null" },
        processingAttempt = obj.optLong("processingAttempt", 0L),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        updatedAt = millisToTimestamp(obj.optLong("updatedAtMs", 0L))
    )

    private fun parseSmsMessageJson(obj: JSONObject): SmsMessage = SmsMessage(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        virtualNumberId = obj.optString("virtualNumberId"),
        recipientNumber = obj.optString("recipientNumber"),
        sender = obj.optString("sender"),
        body = obj.optString("body"),
        detectedOtp = obj.optString("detectedOtp").takeIf { it.isNotBlank() && it != "null" },
        hasOtp = obj.optBoolean("hasOtp", false),
        read = obj.optBoolean("read", false),
        archived = obj.optBoolean("archived", false),
        pinned = obj.optBoolean("pinned", false),
        providerMessageId = obj.optString("providerMessageId"),
        receivedAt = millisToTimestamp(obj.optLong("receivedAtMs", 0L)),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L)),
        updatedAt = millisToTimestamp(obj.optLong("updatedAtMs", 0L))
    )

    private fun parsePrivacyLogJson(obj: JSONObject): PrivacyAuditLog = PrivacyAuditLog(
        id = obj.optString("id"),
        userId = obj.optString("userId"),
        eventType = obj.optString("eventType", PrivacyEventType.PRIVACY_UPDATED.name),
        summary = obj.optString("summary"),
        createdAt = millisToTimestamp(obj.optLong("createdAtMs", 0L))
    )

    private fun jsonObjectToMap(obj: JSONObject): Map<String, Any?> {
        val result = mutableMapOf<String, Any?>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            val value = obj.opt(key)
            result[key] = if (value === JSONObject.NULL) null else value
        }
        return result
    }
}
