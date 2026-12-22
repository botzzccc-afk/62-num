package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Autorenew
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Policy
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.example.data.model.NumberReplacementJob
import com.example.data.model.NumberRequest
import com.example.data.model.PrivacyAuditLog
import com.example.data.model.ReplacementStatus
import com.example.data.model.SmsMessage
import com.example.data.model.UserProfile
import com.example.data.model.VirtualNumber
import com.example.ui.components.ObsidianGlassCard
import com.example.ui.components.SectionHeading
import com.example.ui.components.StatusPill
import com.example.ui.components.StatusTone
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.SapphireBlue
import com.example.ui.theme.StatusExpiredRose
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.TextTertiary
import com.example.ui.viewmodel.UiState
import java.text.SimpleDateFormat
import java.util.Locale

@Composable
fun HistoryScreen(
    currentUserId: String,
    profileState: UiState<UserProfile?>,
    numbersState: UiState<List<VirtualNumber>>,
    messagesState: UiState<List<SmsMessage>>,
    requestsState: UiState<List<NumberRequest>>,
    replacementJobsState: UiState<List<NumberReplacementJob>>,
    logsState: UiState<List<PrivacyAuditLog>>,
    onToggleRead: (SmsMessage) -> Unit,
    onTogglePinned: (SmsMessage) -> Unit,
    onToggleArchived: (SmsMessage) -> Unit,
    onDeleteMessage: (String) -> Unit,
    onCancelRequest: (String) -> Unit,
    onClearArchivedSms: () -> Unit,
    onClearPrivacyLogs: () -> Unit,
    onCopiedOtp: (String) -> Unit
) {
    var selectedTab by remember { mutableIntStateOf(0) }
    var confirmClearType by remember { mutableStateOf<String?>(null) }

    val profile = (profileState as? UiState.Success)?.data
    val verifiedNumbers = (numbersState as? UiState.Success)?.data.orEmpty()
    val numberLookup = remember(verifiedNumbers) { verifiedNumbers.associateBy { it.id } }
    val archivedMessages = (messagesState as? UiState.Success)?.data.orEmpty().filter { it.archived }
    val requests = (requestsState as? UiState.Success)?.data.orEmpty()
    val replacementJobs = (replacementJobsState as? UiState.Success)?.data.orEmpty()
    val logs = (logsState as? UiState.Success)?.data.orEmpty()

    if (confirmClearType != null) {
        val isSms = confirmClearType == "sms"
        AlertDialog(
            onDismissRequest = { confirmClearType = null },
            containerColor = ObsidianCardElevated,
            title = {
                Text(
                    if (isSms) "Hapus Riwayat SMS Arsip?" else "Hapus Log Privasi?",
                    color = TextPrimary
                )
            },
            text = {
                Text(
                    if (isSms) "Seluruh pesan SMS yang telah diarsipkan akan dihapus permanen dari akun Anda."
                    else "Seluruh catatan audit aktivitas privasi akun Anda akan dihapus permanen.",
                    color = TextSecondary
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (isSms) onClearArchivedSms() else onClearPrivacyLogs()
                        confirmClearType = null
                    }
                ) {
                    Text("Hapus Permanen", color = StatusExpiredRose)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearType = null }) {
                    Text("Batal", color = TextSecondary)
                }
            }
        )
    }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 720.dp)
        ) {
            Column(modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp)) {
                SectionHeading(
                    title = "Riwayat & Log Akun",
                    subtitle = "Arsip SMS, permintaan nomor +62, dan catatan privasi",
                    trailing = {
                        if (selectedTab == 0 && archivedMessages.isNotEmpty()) {
                            TextButton(
                                onClick = { confirmClearType = "sms" },
                                modifier = Modifier.testTag("clear_archived_sms_button")
                            ) {
                                Icon(Icons.Rounded.DeleteSweep, contentDescription = null, tint = StatusExpiredRose, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Bersihkan", color = StatusExpiredRose)
                            }
                        } else if (selectedTab == 2 && logs.isNotEmpty()) {
                            TextButton(
                                onClick = { confirmClearType = "logs" },
                                modifier = Modifier.testTag("clear_privacy_logs_button")
                            ) {
                                Icon(Icons.Rounded.DeleteSweep, contentDescription = null, tint = StatusExpiredRose, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(4.dp))
                                Text("Bersihkan", color = StatusExpiredRose)
                            }
                        }
                    }
                )
            }

            PrimaryTabRow(
                selectedTabIndex = selectedTab,
                containerColor = ObsidianCard,
                contentColor = ElectricPurple
            ) {
                Tab(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    text = { Text("Arsip SMS") },
                    modifier = Modifier.testTag("history_tab_sms")
                )
                Tab(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    text = { Text("Permintaan") },
                    modifier = Modifier.testTag("history_tab_requests")
                )
                Tab(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    text = { Text("Log Privasi") },
                    modifier = Modifier.testTag("history_tab_logs")
                )
            }

            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(horizontal = 20.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                when (selectedTab) {
                    0 -> {
                        if (messagesState is UiState.Loading) {
                            item { LoadingRow() }
                        } else if (messagesState is UiState.Error) {
                            item { ErrorBanner(message = messagesState.message) }
                        } else if (archivedMessages.isEmpty()) {
                            item {
                                EmptyHistoryCard(
                                    icon = Icons.Rounded.History,
                                    title = "Belum Ada Riwayat SMS Arsip",
                                    body = "Pesan SMS asli yang Anda arsipkan dari Inbox akan muncul di sini sesuai kebijakan retensi akun."
                                )
                            }
                        } else {
                            items(archivedMessages, key = { it.id }) { msg ->
                                val ownerNum = numberLookup[msg.virtualNumberId]
                                SmsMessageCard(
                                    message = msg,
                                    isVerifiedOwnerNumber = isMessageFromVerifiedOwnedNumber(
                                        msg,
                                        currentUserId,
                                        verifiedNumbers
                                    ),
                                    isReplacedOldNumber = ownerNum?.replacedByNumberId != null,
                                    maskOtpDefault = profile?.maskOtpByDefault ?: true,
                                    hidePreview = profile?.hideMessagePreview ?: true,
                                    otpHighlightEnabled = profile?.otpHighlightEnabled ?: true,
                                    onToggleRead = { onToggleRead(msg) },
                                    onTogglePinned = { onTogglePinned(msg) },
                                    onToggleArchived = { onToggleArchived(msg) },
                                    onDelete = { onDeleteMessage(msg.id) },
                                    onCopiedOtp = onCopiedOtp
                                )
                            }
                        }
                    }

                    1 -> {
                        if (replacementJobsState is UiState.Error) {
                            item { ErrorBanner(message = replacementJobsState.message) }
                        } else if (replacementJobs.isNotEmpty()) {
                            item {
                                SectionHeading(
                                    title = "Riwayat Pergantian Nomor",
                                    subtitle = "Pemantauan otomatis masa berlaku via Cloudflare Cron Trigger"
                                )
                            }
                            items(replacementJobs, key = { "job_${it.id}" }) { job ->
                                ReplacementJobCard(
                                    job = job,
                                    oldNumberLabel = numberLookup[job.oldNumberId]?.e164Number ?: job.oldNumberId,
                                    newNumberLabel = job.newNumberId?.let { id ->
                                        numberLookup[id]?.e164Number ?: id
                                    }
                                )
                            }
                        }

                        if (requestsState is UiState.Loading) {
                            item { LoadingRow() }
                        } else if (requestsState is UiState.Error) {
                            item { ErrorBanner(message = requestsState.message) }
                        } else if (requests.isEmpty() && replacementJobs.isEmpty()) {
                            item {
                                EmptyHistoryCard(
                                    icon = Icons.Rounded.Autorenew,
                                    title = "Belum Ada Riwayat Permintaan",
                                    body = "Setiap pengajuan dan pergantian nomor virtual +62 akan tercatat secara permanen di akun Anda."
                                )
                            }
                        } else if (requests.isNotEmpty()) {
                            if (replacementJobs.isNotEmpty()) {
                                item {
                                    SectionHeading(
                                        title = "Permintaan Nomor +62",
                                        subtitle = "Catatan pengajuan awal melalui backend"
                                    )
                                }
                            }
                            items(requests, key = { it.id }) { req ->
                                NumberRequestCard(
                                    request = req,
                                    onCancel = { onCancelRequest(req.id) }
                                )
                            }
                        }
                    }

                    2 -> {
                        if (logsState is UiState.Loading) {
                            item { LoadingRow() }
                        } else if (logsState is UiState.Error) {
                            item { ErrorBanner(message = logsState.message) }
                        } else if (logs.isEmpty()) {
                            item {
                                EmptyHistoryCard(
                                    icon = Icons.Rounded.Policy,
                                    title = "Belum Ada Log Aktivitas",
                                    body = "Perubahan pengaturan privasi dan permintaan nomor akan direkam secara transparan di sini."
                                )
                            }
                        } else {
                            items(logs, key = { it.id }) { log ->
                                PrivacyLogCard(log = log)
                            }
                        }
                    }
                }
                item { Spacer(modifier = Modifier.height(12.dp)) }
            }
        }
    }
}

@Composable
private fun ReplacementJobCard(
    job: NumberReplacementJob,
    oldNumberLabel: String,
    newNumberLabel: String?
) {
    val tone = when (job.parsedStatus) {
        ReplacementStatus.REPLACEMENT_PENDING -> StatusTone.INACTIVE
        ReplacementStatus.REPLACING -> StatusTone.PURPLE
        ReplacementStatus.REPLACED -> StatusTone.ACTIVE
        ReplacementStatus.REPLACEMENT_FAILED -> StatusTone.EXPIRED
    }
    val reasonLabel = when (job.reason) {
        "EXPIRED" -> "Sudah Kedaluwarsa"
        "EXPIRING_SOON" -> "Mendekati Kedaluwarsa"
        "MANUAL_TRIGGER" -> "Pemeriksaan Manual"
        else -> job.reason
    }
    val retryStr = job.nextRetryAt?.toDate()?.let {
        SimpleDateFormat("dd MMM yyyy, HH:mm", Locale.forLanguageTag("id-ID")).format(it)
    }

    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                StatusPill(label = job.parsedStatus.labelId, tone = tone)
                Text(
                    text = "Percobaan ${job.attempts}/${job.maxAttempts}",
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
            }
            Text(
                text = "Dari: $oldNumberLabel",
                style = MaterialTheme.typography.titleSmall,
                color = TextPrimary
            )
            if (!newNumberLabel.isNullOrBlank()) {
                Text(
                    text = "Ke: $newNumberLabel",
                    style = MaterialTheme.typography.bodySmall,
                    color = SapphireBlue
                )
            }
            Text(
                text = "Alasan: $reasonLabel • Nomor lama dilepas: ${if (job.oldNumberReleased) "Ya" else "Belum"}",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
            if (retryStr != null && job.parsedStatus == ReplacementStatus.REPLACEMENT_PENDING) {
                Text(
                    text = "Jadwal retry berikutnya: $retryStr",
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
            }
            if (!job.statusNote.isNullOrBlank()) {
                Text(
                    text = job.statusNote,
                    style = MaterialTheme.typography.bodySmall,
                    color = TextTertiary
                )
            }
        }
    }
}

@Composable
private fun PrivacyLogCard(log: PrivacyAuditLog) {
    val timeStr = log.createdAt?.toDate()?.let {
        SimpleDateFormat("dd MMM yyyy, HH:mm", Locale.forLanguageTag("id-ID")).format(it)
    } ?: "Baru saja"

    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                StatusPill(label = log.parsedEventType.labelId, tone = StatusTone.PURPLE)
                Text(
                    text = timeStr,
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
            }
            Text(
                text = log.summary,
                style = MaterialTheme.typography.bodyMedium,
                color = TextPrimary
            )
        }
    }
}

@Composable
private fun EmptyHistoryCard(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    body: String
) {
    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = SapphireBlue,
                modifier = Modifier.size(36.dp)
            )
            Text(
                text = title,
                style = MaterialTheme.typography.titleMedium,
                color = TextPrimary
            )
            Text(
                text = body,
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
        }
    }
}

@Composable
private fun LoadingRow() {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 36.dp),
        contentAlignment = Alignment.Center
    ) {
        CircularProgressIndicator(color = ElectricPurple)
    }
}
