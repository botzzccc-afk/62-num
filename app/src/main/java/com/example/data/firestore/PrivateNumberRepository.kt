package com.example.data.firestore

import android.content.Context
import com.example.BuildConfig
import com.example.data.adapter.NumberProviderRegistry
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
import com.example.data.worker.ReplacementTriggerResult
import com.example.data.worker.WorkerApiClient
import com.example.data.worker.WorkerBootstrapData
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.isActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val ALLOWED_RETENTION_DAYS = setOf(0L, 7L, 30L, 90L)
private const val POLL_INTERVAL_MS = 20_000L

/**
 * Repositori Private Number +62 yang telah dimigrasikan ke **Cloudflare Workers + D1**.
 * - Login tetap menggunakan Firebase Authentication (Spark gratis).
 * - Seluruh pembacaan/penulisan data melalui HTTPS Worker dengan Bearer Firebase ID Token.
 * - Tidak lagi memanggil Cloud Functions maupun Firestore secara langsung saat runtime.
 */
class PrivateNumberRepository(
    private val auth: FirebaseAuth = Firebase.auth,
    workerBaseUrl: String = BuildConfig.WORKER_BASE_URL,
    private val workerClient: WorkerApiClient = WorkerApiClient(
        auth = auth,
        rawBaseUrl = workerBaseUrl
    )
) {
    @Suppress("UNUSED_PARAMETER")
    constructor(context: Context) : this(
        auth = Firebase.auth,
        workerBaseUrl = BuildConfig.WORKER_BASE_URL
    )

    private val refreshMutex = Mutex()
    private val stateFlow = MutableStateFlow<Pair<String, WorkerBootstrapData>?>(null)
    private var lastFetchAtMs = 0L

    private fun requireUserId(): String =
        auth.currentUser?.uid?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("Pengguna wajib masuk dengan Google sebelum mengakses layanan.")

    private suspend fun refreshBootstrap(uid: String, force: Boolean = true): WorkerBootstrapData =
        refreshMutex.withLock {
            if (auth.currentUser?.uid != uid) {
                stateFlow.value = null
                throw IllegalStateException("Sesi pengguna telah berubah.")
            }
            val now = System.currentTimeMillis()
            val cached = stateFlow.value
            if (!force && cached != null && cached.first == uid && now - lastFetchAtMs < 3_000L) {
                return cached.second
            }
            val data = workerClient.fetchBootstrap()
            if (data.profile.userId != uid) {
                throw IllegalStateException("Respons backend tidak sesuai dengan UID sesi aktif.")
            }
            lastFetchAtMs = System.currentTimeMillis()
            stateFlow.value = uid to data
            data
        }

    private fun observeBootstrap(uid: String): Flow<WorkerBootstrapData> = flow {
        if (stateFlow.value?.first != uid) {
            stateFlow.value = null
            lastFetchAtMs = 0L
        }

        // Ambil data awal (dikoalesi dalam lock sehingga 5 stream hanya memicu 1 GET /api/bootstrap).
        emit(refreshBootstrap(uid, force = false))

        var lastEmitted = stateFlow.value?.second
        while (currentCoroutineContext().isActive) {
            delay(1_000L)
            val current = stateFlow.value
            if (current != null && current.first == uid && current.second !== lastEmitted) {
                lastEmitted = current.second
                emit(current.second)
            }
            if (System.currentTimeMillis() - lastFetchAtMs >= POLL_INTERVAL_MS) {
                try {
                    val fresh = refreshBootstrap(uid, force = false)
                    if (fresh !== lastEmitted) {
                        lastEmitted = fresh
                        emit(fresh)
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    // Pertahankan snapshot terakhir saat gangguan jaringan sementara.
                }
            }
        }
    }

    fun observeUserProfile(uid: String): Flow<UserProfile?> =
        observeBootstrap(uid)
            .mapNotNull { it.profile }
            .distinctUntilChanged()
            .catch { throw it }

    fun observeVirtualNumbers(uid: String): Flow<List<VirtualNumber>> =
        observeBootstrap(uid)
            .mapNotNull { it.virtualNumbers }
            .distinctUntilChanged()
            .catch { throw it }

    fun observeNumberRequests(uid: String): Flow<List<NumberRequest>> =
        observeBootstrap(uid)
            .mapNotNull { it.numberRequests }
            .distinctUntilChanged()
            .catch { throw it }

    fun observeMessages(uid: String): Flow<List<SmsMessage>> =
        observeBootstrap(uid)
            .mapNotNull { it.messages }
            .distinctUntilChanged()
            .catch { throw it }

    fun observePrivacyLogs(uid: String): Flow<List<PrivacyAuditLog>> =
        observeBootstrap(uid)
            .mapNotNull { it.privacyLogs }
            .distinctUntilChanged()
            .catch { throw it }

    fun observeReplacementJobs(uid: String): Flow<List<NumberReplacementJob>> =
        observeBootstrap(uid)
            .mapNotNull { it.replacementJobs }
            .distinctUntilChanged()
            .catch { throw it }

    fun observeNotifications(uid: String): Flow<List<AppNotification>> =
        observeBootstrap(uid)
            .mapNotNull { it.notifications }
            .distinctUntilChanged()
            .catch { throw it }

    suspend fun ensureUserProfile(
        displayName: String,
        email: String,
        photoUrl: String?
    ): Result<Unit> {
        val uid = auth.currentUser?.uid ?: return Result.failure(
            IllegalStateException("Pengguna belum terautentikasi.")
        )
        return try {
            // Worker menginisialisasi profil menggunakan klaim token terverifikasi.
            workerClient.ensureUserProfile()
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun updatePrivacySettings(
        maskOtpByDefault: Boolean,
        maskNumbersOnDashboard: Boolean,
        hideMessagePreview: Boolean,
        autoDeleteDays: Long,
        otpHighlightEnabled: Boolean,
        privacyAuditEnabled: Boolean
    ): Result<Unit> {
        return try {
            val uid = requireUserId()
            require(autoDeleteDays in ALLOWED_RETENTION_DAYS) {
                "Periode retensi otomatis tidak valid."
            }
            workerClient.updatePrivacySettings(
                maskOtpByDefault = maskOtpByDefault,
                maskNumbersOnDashboard = maskNumbersOnDashboard,
                hideMessagePreview = hideMessagePreview,
                autoDeleteDays = autoDeleteDays,
                otpHighlightEnabled = otpHighlightEnabled,
                privacyAuditEnabled = privacyAuditEnabled
            )
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    /**
     * Mengajukan nomor virtual Indonesia (+62) melalui endpoint HTTPS Cloudflare Worker
     * `POST /requestIndonesianNumber` dengan autentikasi Bearer Firebase ID Token.
     */
    suspend fun submitNumberRequest(
        preferredType: PreferredNumberType,
        purpose: String,
        providerKey: String = NumberProviderRegistry.ACTIVE_ADAPTER_KEY,
        requestId: String = NumberRequestCallableHelper.generateRequestId()
    ): Result<NumberRequestCallableResult> {
        return try {
            val uid = requireUserId()
            val cleanPurpose = purpose.trim()
            require(cleanPurpose.length in 3..120) {
                "Tujuan penggunaan harus 3 hingga 120 karakter."
            }
            val cleanProviderKey = providerKey.trim().lowercase().take(60).ifBlank {
                NumberProviderRegistry.ACTIVE_ADAPTER_KEY
            }
            val cleanRequestId = requestId.trim()
            require(NumberRequestCallableHelper.isValidRequestId(cleanRequestId)) {
                "ID permintaan tidak valid."
            }

            val result = workerClient.requestIndonesianNumber(
                requestId = cleanRequestId,
                preferredType = preferredType,
                purpose = cleanPurpose,
                providerKey = cleanProviderKey
            )

            // Segarkan cache bootstrap agar status terbaru tampil di Dashboard & Riwayat.
            runCatching { refreshBootstrap(uid) }
            Result.success(result)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun cancelNumberRequest(requestId: String): Result<Unit> {
        return try {
            val uid = requireUserId()
            require(requestId.isNotBlank()) { "ID permintaan tidak boleh kosong." }
            workerClient.cancelNumberRequest(requestId)
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun updateMessageFlags(
        messageId: String,
        read: Boolean,
        archived: Boolean,
        pinned: Boolean
    ): Result<Unit> {
        return try {
            val uid = requireUserId()
            require(messageId.isNotBlank()) { "ID pesan tidak boleh kosong." }
            workerClient.updateMessageFlags(
                messageId = messageId,
                read = read,
                archived = archived,
                pinned = pinned
            )
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun deleteMessage(messageId: String): Result<Unit> {
        return try {
            val uid = requireUserId()
            require(messageId.isNotBlank()) { "ID pesan tidak boleh kosong." }
            workerClient.deleteMessage(messageId)
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun clearPrivacyLogs(): Result<Unit> {
        return try {
            val uid = requireUserId()
            workerClient.clearPrivacyLogs()
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun clearArchivedMessages(): Result<Unit> {
        return try {
            val uid = requireUserId()
            workerClient.clearArchivedMessages()
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun logAdapterChecked(): Result<Unit> {
        return try {
            val uid = requireUserId()
            workerClient.appendAuditEvent(
                eventType = PrivacyEventType.ADAPTER_CHECKED,
                summary = "Pemeriksaan adapter Worker: belum ada penyedia +62 gratis permanen yang aktif."
            )
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun setNumberAutoReplace(numberId: String, enabled: Boolean): Result<Unit> {
        return try {
            val uid = requireUserId()
            require(numberId.isNotBlank()) { "ID nomor tidak boleh kosong." }
            workerClient.setNumberAutoReplace(numberId, enabled)
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun requestNumberReplacement(numberId: String): Result<ReplacementTriggerResult> {
        return try {
            val uid = requireUserId()
            require(numberId.isNotBlank()) { "ID nomor tidak boleh kosong." }
            val res = workerClient.requestNumberReplacement(numberId)
            runCatching { refreshBootstrap(uid) }
            Result.success(res)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun markNotificationRead(notificationId: String): Result<Unit> {
        return try {
            val uid = requireUserId()
            workerClient.markNotificationRead(notificationId)
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun markAllNotificationsRead(): Result<Unit> {
        return try {
            val uid = requireUserId()
            workerClient.markAllNotificationsRead()
            refreshBootstrap(uid)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
