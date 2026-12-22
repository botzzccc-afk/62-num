package com.example.ui.viewmodel

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.adapter.NumberProviderRegistry
import com.example.data.firestore.PrivateNumberRepository
import com.example.data.functions.NumberRequestCallableHelper
import com.example.data.functions.NumberRequestCallableResult
import com.example.data.model.AppNotification
import com.example.data.model.NumberReplacementJob
import com.example.data.model.NumberRequest
import com.example.data.model.PreferredNumberType
import com.example.data.model.PrivacyAuditLog
import com.example.data.model.SmsMessage
import com.example.data.model.UserProfile
import com.example.data.model.VirtualNumber
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

sealed interface UiState<out T> {
    data object Loading : UiState<Nothing>
    data class Success<T>(val data: T) : UiState<T>
    data class Error(val message: String) : UiState<Nothing>
}

sealed interface RequestSubmissionState {
    data object Idle : RequestSubmissionState
    data object Submitting : RequestSubmissionState
    data class Responded(val result: NumberRequestCallableResult) : RequestSubmissionState
    data class Failed(val message: String) : RequestSubmissionState
}

enum class InboxFilter(val labelId: String) {
    ALL("Semua"),
    OTP("OTP"),
    UNREAD("Belum Dibaca"),
    PINNED("Disematkan")
}

class MainViewModel(
    private val repository: PrivateNumberRepository,
    val currentUserId: String,
    userDisplayName: String,
    userEmail: String,
    userPhotoUrl: String?
) : ViewModel() {

    private companion object {
        const val TAG = "PrivateNumberVM"
        const val STOP_TIMEOUT_MILLIS = 5000L
    }

    private fun <T> Flow<T>.toUiStateFlow(): StateFlow<UiState<T>> =
        this.map<T, UiState<T>> { UiState.Success(it) }
            .catch { error ->
                val firestoreError = generateSequence(error) { it.cause }
                    .filterIsInstance<FirebaseFirestoreException>()
                    .firstOrNull()
                if (firestoreError == null && error is CancellationException) throw error
                val rootError = firestoreError ?: error
                Log.w(TAG, "Stream Worker D1 gagal", rootError)
                emit(UiState.Error(rootError.message ?: "Gagal memuat data dari Cloudflare Worker."))
            }
            .stateIn(
                scope = viewModelScope,
                started = SharingStarted.WhileSubscribed(STOP_TIMEOUT_MILLIS),
                initialValue = UiState.Loading
            )

    val userProfile: StateFlow<UiState<UserProfile?>> =
        repository.observeUserProfile(currentUserId).toUiStateFlow()

    val virtualNumbers: StateFlow<UiState<List<VirtualNumber>>> =
        repository.observeVirtualNumbers(currentUserId).toUiStateFlow()

    val numberRequests: StateFlow<UiState<List<NumberRequest>>> =
        repository.observeNumberRequests(currentUserId).toUiStateFlow()

    val messages: StateFlow<UiState<List<SmsMessage>>> =
        repository.observeMessages(currentUserId).toUiStateFlow()

    val privacyLogs: StateFlow<UiState<List<PrivacyAuditLog>>> =
        repository.observePrivacyLogs(currentUserId).toUiStateFlow()

    val replacementJobs: StateFlow<UiState<List<NumberReplacementJob>>> =
        repository.observeReplacementJobs(currentUserId).toUiStateFlow()

    val notifications: StateFlow<UiState<List<AppNotification>>> =
        repository.observeNotifications(currentUserId).toUiStateFlow()

    private val _selectedInboxFilter = MutableStateFlow(InboxFilter.ALL)
    val selectedInboxFilter: StateFlow<InboxFilter> = _selectedInboxFilter.asStateFlow()

    private val _inboxSearchQuery = MutableStateFlow("")
    val inboxSearchQuery: StateFlow<String> = _inboxSearchQuery.asStateFlow()

    private val _isActionBusy = MutableStateFlow(false)
    val isActionBusy: StateFlow<Boolean> = _isActionBusy.asStateFlow()

    private val _requestSubmissionState =
        MutableStateFlow<RequestSubmissionState>(RequestSubmissionState.Idle)
    val requestSubmissionState: StateFlow<RequestSubmissionState> =
        _requestSubmissionState.asStateFlow()

    private val _feedbackMessage = MutableStateFlow<String?>(null)
    val feedbackMessage: StateFlow<String?> = _feedbackMessage.asStateFlow()

    init {
        viewModelScope.launch {
            val res = repository.ensureUserProfile(
                displayName = userDisplayName,
                email = userEmail,
                photoUrl = userPhotoUrl
            )
            res.onFailure {
                _feedbackMessage.value = "Profil belum dapat disinkronkan: ${it.localizedMessage ?: "Coba lagi."}"
            }
        }
    }

    fun selectInboxFilter(filter: InboxFilter) {
        _selectedInboxFilter.value = filter
    }

    fun updateInboxSearch(query: String) {
        _inboxSearchQuery.value = query
    }

    fun clearFeedback() {
        _feedbackMessage.value = null
    }

    fun postFeedback(message: String) {
        _feedbackMessage.value = message
    }

    fun clearRequestSubmissionState() {
        _requestSubmissionState.value = RequestSubmissionState.Idle
    }

    fun submitNumberRequest(
        preferredType: PreferredNumberType,
        purpose: String,
        providerKey: String = NumberProviderRegistry.ACTIVE_ADAPTER_KEY
    ) {
        val trimmed = purpose.trim()
        if (trimmed.length < 3) {
            _feedbackMessage.value = "Isi tujuan penggunaan minimal 3 karakter."
            return
        }
        viewModelScope.launch {
            _isActionBusy.value = true
            _requestSubmissionState.value = RequestSubmissionState.Submitting
            val result = repository.submitNumberRequest(preferredType, trimmed, providerKey)
            _isActionBusy.value = false
            result.onSuccess { callableResult ->
                _requestSubmissionState.value = RequestSubmissionState.Responded(callableResult)
                _feedbackMessage.value = NumberRequestCallableHelper.formatStatusMessage(callableResult)
            }.onFailure { err ->
                val msg = err.localizedMessage?.takeIf { it.isNotBlank() }
                    ?: "Gagal menghubungi layanan permintaan nomor di backend."
                _requestSubmissionState.value = RequestSubmissionState.Failed(msg)
                _feedbackMessage.value = msg
            }
        }
    }

    fun cancelNumberRequest(requestId: String) {
        viewModelScope.launch {
            _isActionBusy.value = true
            val result = repository.cancelNumberRequest(requestId)
            _isActionBusy.value = false
            result.onSuccess {
                _feedbackMessage.value = "Permintaan nomor berhasil dibatalkan."
            }.onFailure { err ->
                _feedbackMessage.value = "Gagal membatalkan: ${err.localizedMessage ?: "Terjadi kesalahan."}"
            }
        }
    }

    fun updatePrivacySettings(
        maskOtpByDefault: Boolean,
        maskNumbersOnDashboard: Boolean,
        hideMessagePreview: Boolean,
        autoDeleteDays: Long,
        otpHighlightEnabled: Boolean,
        privacyAuditEnabled: Boolean
    ) {
        viewModelScope.launch {
            _isActionBusy.value = true
            val result = repository.updatePrivacySettings(
                maskOtpByDefault = maskOtpByDefault,
                maskNumbersOnDashboard = maskNumbersOnDashboard,
                hideMessagePreview = hideMessagePreview,
                autoDeleteDays = autoDeleteDays,
                otpHighlightEnabled = otpHighlightEnabled,
                privacyAuditEnabled = privacyAuditEnabled
            )
            _isActionBusy.value = false
            result.onSuccess {
                _feedbackMessage.value = "Pengaturan privasi disimpan ke akun pribadi."
            }.onFailure { err ->
                _feedbackMessage.value = "Gagal menyimpan privasi: ${err.localizedMessage ?: "Terjadi kesalahan."}"
            }
        }
    }

    fun toggleMessageRead(msg: SmsMessage) {
        viewModelScope.launch {
            repository.updateMessageFlags(msg.id, read = !msg.read, archived = msg.archived, pinned = msg.pinned)
                .onFailure { _feedbackMessage.value = "Gagal memperbarui status baca." }
        }
    }

    fun toggleMessagePinned(msg: SmsMessage) {
        viewModelScope.launch {
            repository.updateMessageFlags(msg.id, read = msg.read, archived = msg.archived, pinned = !msg.pinned)
                .onFailure { _feedbackMessage.value = "Gagal memperbarui sematan." }
        }
    }

    fun toggleMessageArchived(msg: SmsMessage) {
        viewModelScope.launch {
            repository.updateMessageFlags(msg.id, read = msg.read, archived = !msg.archived, pinned = msg.pinned)
                .onSuccess {
                    _feedbackMessage.value = if (!msg.archived) {
                        "SMS dipindahkan ke riwayat arsip."
                    } else {
                        "SMS dikembalikan ke inbox aktif."
                    }
                }
                .onFailure { _feedbackMessage.value = "Gagal memperbarui arsip." }
        }
    }

    fun deleteMessage(messageId: String) {
        viewModelScope.launch {
            repository.deleteMessage(messageId)
                .onSuccess { _feedbackMessage.value = "Pesan SMS dihapus permanen." }
                .onFailure { _feedbackMessage.value = "Gagal menghapus pesan." }
        }
    }

    fun clearArchivedMessages() {
        viewModelScope.launch {
            _isActionBusy.value = true
            repository.clearArchivedMessages()
                .onSuccess { _feedbackMessage.value = "Seluruh riwayat SMS arsip berhasil dibersihkan." }
                .onFailure { _feedbackMessage.value = "Gagal membersihkan riwayat SMS." }
            _isActionBusy.value = false
        }
    }

    fun clearPrivacyLogs() {
        viewModelScope.launch {
            _isActionBusy.value = true
            repository.clearPrivacyLogs()
                .onSuccess { _feedbackMessage.value = "Log aktivitas privasi telah dibersihkan." }
                .onFailure { _feedbackMessage.value = "Gagal membersihkan log privasi." }
            _isActionBusy.value = false
        }
    }

    fun recordAdapterInspection() {
        viewModelScope.launch {
            repository.logAdapterChecked()
        }
    }

    fun toggleAutoReplace(numberId: String, enabled: Boolean) {
        viewModelScope.launch {
            _isActionBusy.value = true
            repository.setNumberAutoReplace(numberId, enabled)
                .onSuccess {
                    _feedbackMessage.value = if (enabled) {
                        "Pergantian nomor otomatis diaktifkan."
                    } else {
                        "Pergantian nomor otomatis dinonaktifkan."
                    }
                }
                .onFailure { err ->
                    _feedbackMessage.value = "Gagal memperbarui auto-ganti: ${err.localizedMessage ?: "Terjadi kesalahan."}"
                }
            _isActionBusy.value = false
        }
    }

    fun requestNumberReplacement(numberId: String) {
        viewModelScope.launch {
            _isActionBusy.value = true
            repository.requestNumberReplacement(numberId)
                .onSuccess { res ->
                    _feedbackMessage.value = "${res.status}: ${res.statusNote}"
                }
                .onFailure { err ->
                    _feedbackMessage.value = err.localizedMessage ?: "Gagal memeriksa nomor pengganti."
                }
            _isActionBusy.value = false
        }
    }

    fun markNotificationRead(notificationId: String) {
        viewModelScope.launch {
            repository.markNotificationRead(notificationId)
        }
    }

    fun markAllNotificationsRead() {
        viewModelScope.launch {
            repository.markAllNotificationsRead()
        }
    }
}
