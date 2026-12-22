package com.example.ui.screens

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.PersistableBundle
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Archive
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.MarkEmailRead
import androidx.compose.material.icons.rounded.MarkEmailUnread
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.Unarchive
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.data.model.SmsMessage
import com.example.data.model.UserProfile
import com.example.data.model.VirtualNumber
import com.example.data.otp.OtpDetector
import com.example.ui.components.ObsidianGlassCard
import com.example.ui.components.SectionHeading
import com.example.ui.components.StatusPill
import com.example.ui.components.StatusTone
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.MonoFontFamily
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.PurpleGlowContainer
import com.example.ui.theme.SapphireBlue
import com.example.ui.theme.SoftLavender
import com.example.ui.theme.StatusExpiredRose
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.TextTertiary
import com.example.ui.viewmodel.InboxFilter
import com.example.ui.viewmodel.UiState
import java.text.SimpleDateFormat
import java.util.Locale

@Composable
fun InboxScreen(
    currentUserId: String,
    profileState: UiState<UserProfile?>,
    numbersState: UiState<List<VirtualNumber>>,
    messagesState: UiState<List<SmsMessage>>,
    selectedFilter: InboxFilter,
    searchQuery: String,
    onSelectFilter: (InboxFilter) -> Unit,
    onSearchChange: (String) -> Unit,
    onToggleRead: (SmsMessage) -> Unit,
    onTogglePinned: (SmsMessage) -> Unit,
    onToggleArchived: (SmsMessage) -> Unit,
    onDeleteMessage: (String) -> Unit,
    onCopiedOtp: (String) -> Unit
) {
    val profile = (profileState as? UiState.Success)?.data
    val maskOtpDefault = profile?.maskOtpByDefault ?: true
    val hidePreview = profile?.hideMessagePreview ?: true
    val otpHighlightEnabled = profile?.otpHighlightEnabled ?: true

    val verifiedNumbers = (numbersState as? UiState.Success)?.data.orEmpty()
    val numberLookup = remember(verifiedNumbers) { verifiedNumbers.associateBy { it.id } }
    var selectedNumberId by remember { mutableStateOf<String?>(null) }

    val allMessages = (messagesState as? UiState.Success)?.data.orEmpty()
    val inboxMessages = remember(allMessages, verifiedNumbers, currentUserId, selectedFilter, selectedNumberId, searchQuery) {
        val base = allMessages
            .filter { !it.archived }
            .filter { selectedNumberId == null || it.virtualNumberId == selectedNumberId }
        val filtered = when (selectedFilter) {
            InboxFilter.ALL -> base
            InboxFilter.OTP -> base.filter { msg ->
                isMessageFromVerifiedOwnedNumber(msg, currentUserId, verifiedNumbers) &&
                    (msg.hasOtp || OtpDetector.detectOtp(msg.body) != null)
            }
            InboxFilter.UNREAD -> base.filter { !it.read }
            InboxFilter.PINNED -> base.filter { it.pinned }
        }
        val query = searchQuery.trim()
        val searched = if (query.isBlank()) filtered else filtered.filter {
            it.sender.contains(query, ignoreCase = true) ||
                it.body.contains(query, ignoreCase = true) ||
                it.recipientNumber.contains(query, ignoreCase = true)
        }
        searched.sortedByDescending { it.pinned }
    }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 720.dp),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                SectionHeading(
                    title = "Inbox SMS Real-Time",
                    subtitle = "Hanya pesan asli dari webhook penyedia resmi milik UID Anda",
                    trailing = {
                        StatusPill(label = "LIVE", tone = StatusTone.BLUE)
                    }
                )
            }

            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = onSearchChange,
                    placeholder = { Text("Cari pengirim atau isi pesan...") },
                    leadingIcon = {
                        Icon(
                            imageVector = Icons.Rounded.Search,
                            contentDescription = null,
                            tint = TextSecondary
                        )
                    },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = ElectricPurple,
                        unfocusedBorderColor = ObsidianBorder,
                        focusedContainerColor = ObsidianCard,
                        unfocusedContainerColor = ObsidianCard,
                        focusedTextColor = TextPrimary,
                        unfocusedTextColor = TextPrimary
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("inbox_search_input")
                )
            }

            item {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    InboxFilter.entries.forEach { filter ->
                        FilterChip(
                            selected = selectedFilter == filter,
                            onClick = { onSelectFilter(filter) },
                            label = { Text(filter.labelId) },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = PurpleGlowContainer,
                                selectedLabelColor = SoftLavender,
                                containerColor = ObsidianCard,
                                labelColor = TextSecondary
                            ),
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = selectedFilter == filter,
                                borderColor = ObsidianBorder,
                                selectedBorderColor = ElectricPurple
                            ),
                            modifier = Modifier.testTag("inbox_filter_${filter.name.lowercase()}")
                        )
                    }
                }
            }

            if (verifiedNumbers.isNotEmpty()) {
                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        FilterChip(
                            selected = selectedNumberId == null,
                            onClick = { selectedNumberId = null },
                            label = { Text("Semua Nomor") },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = PurpleGlowContainer,
                                selectedLabelColor = SoftLavender,
                                containerColor = ObsidianCard,
                                labelColor = TextSecondary
                            ),
                            border = FilterChipDefaults.filterChipBorder(
                                enabled = true,
                                selected = selectedNumberId == null,
                                borderColor = ObsidianBorder,
                                selectedBorderColor = ElectricPurple
                            ),
                            modifier = Modifier.testTag("inbox_number_filter_all")
                        )
                        verifiedNumbers.forEach { num ->
                            val isOld = num.replacedByNumberId != null
                            val suffix = if (isOld) " (Nomor Lama)" else " (Aktif)"
                            FilterChip(
                                selected = selectedNumberId == num.id,
                                onClick = { selectedNumberId = num.id },
                                label = { Text("${num.e164Number}$suffix") },
                                colors = FilterChipDefaults.filterChipColors(
                                    selectedContainerColor = PurpleGlowContainer,
                                    selectedLabelColor = SoftLavender,
                                    containerColor = ObsidianCard,
                                    labelColor = TextSecondary
                                ),
                                border = FilterChipDefaults.filterChipBorder(
                                    enabled = true,
                                    selected = selectedNumberId == num.id,
                                    borderColor = ObsidianBorder,
                                    selectedBorderColor = SapphireBlue
                                ),
                                modifier = Modifier.testTag("inbox_number_filter_${num.id}")
                            )
                        }
                    }
                }
            }

            when (messagesState) {
                is UiState.Loading -> {
                    item {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 48.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            CircularProgressIndicator(color = ElectricPurple)
                        }
                    }
                }

                is UiState.Error -> {
                    item {
                        ErrorBanner(message = messagesState.message)
                    }
                }

                is UiState.Success -> {
                    if (inboxMessages.isEmpty()) {
                        item {
                            ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 12.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    Image(
                                        painter = painterResource(id = R.drawable.img_empty_vault_1797865375054),
                                        contentDescription = "Ilustrasi inbox SMS kosong",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(120.dp)
                                            .clip(RoundedCornerShape(20.dp))
                                    )
                                    Text(
                                        text = "Belum Ada SMS Masuk",
                                        style = MaterialTheme.typography.titleMedium,
                                        color = TextPrimary
                                    )
                                    Text(
                                        text = "Pesan SMS dan kode OTP hanya muncul setelah webhook resmi penyedia di backend menerima SMS ke nomor privat Anda. Tidak ada SMS atau OTP buatan.",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = TextSecondary
                                    )
                                    StatusPill(label = "MENUNGGU WEBHOOK RESMI", tone = StatusTone.PURPLE)
                                }
                            }
                        }
                    } else {
                        items(inboxMessages, key = { it.id }) { msg ->
                            val ownerNum = numberLookup[msg.virtualNumberId]
                            SmsMessageCard(
                                message = msg,
                                isVerifiedOwnerNumber = isMessageFromVerifiedOwnedNumber(
                                    msg,
                                    currentUserId,
                                    verifiedNumbers
                                ),
                                isReplacedOldNumber = ownerNum?.replacedByNumberId != null,
                                maskOtpDefault = maskOtpDefault,
                                hidePreview = hidePreview,
                                otpHighlightEnabled = otpHighlightEnabled,
                                onToggleRead = { onToggleRead(msg) },
                                onTogglePinned = { onTogglePinned(msg) },
                                onToggleArchived = { onToggleArchived(msg) },
                                onDelete = { onDeleteMessage(msg.id) },
                                onCopiedOtp = onCopiedOtp
                            )
                        }
                    }
                }
            }

            item { Spacer(modifier = Modifier.height(12.dp)) }
        }
    }
}

fun isMessageFromVerifiedOwnedNumber(
    message: SmsMessage,
    currentUserId: String,
    verifiedNumbers: List<VirtualNumber>
): Boolean {
    if (currentUserId.isBlank() || message.userId != currentUserId) return false
    return verifiedNumbers.any { num ->
        num.userId == currentUserId &&
            num.id == message.virtualNumberId &&
            num.e164Number == message.recipientNumber &&
            num.exclusive
    }
}

@Composable
fun SmsMessageCard(
    message: SmsMessage,
    isVerifiedOwnerNumber: Boolean,
    maskOtpDefault: Boolean,
    hidePreview: Boolean,
    otpHighlightEnabled: Boolean,
    onToggleRead: () -> Unit,
    onTogglePinned: () -> Unit,
    onToggleArchived: () -> Unit,
    onDelete: () -> Unit,
    onCopiedOtp: (String) -> Unit,
    isReplacedOldNumber: Boolean = false
) {
    val context = LocalContext.current
    // Hanya tampilkan/ekstrak OTP bila pesan berasal dari nomor milik pengguna terverifikasi.
    val otpCode = remember(message.detectedOtp, message.body, isVerifiedOwnerNumber) {
        if (!isVerifiedOwnerNumber) null
        else message.detectedOtp?.takeIf { it.isNotBlank() } ?: OtpDetector.detectOtp(message.body)
    }
    var revealOtp by remember(message.id, maskOtpDefault) { mutableStateOf(!maskOtpDefault) }
    var revealBody by remember(message.id, hidePreview) { mutableStateOf(!hidePreview) }

    val timeLabel = (message.receivedAt ?: message.createdAt)?.toDate()?.let {
        SimpleDateFormat("dd MMM, HH:mm", Locale.forLanguageTag("id-ID")).format(it)
    } ?: "Baru saja"

    ObsidianGlassCard(
        borderColor = if (!message.read) ElectricPurple.copy(alpha = 0.55f) else ObsidianBorder,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    if (!message.read) {
                        Box(
                            modifier = Modifier
                                .size(8.dp)
                                .background(ElectricPurple, RoundedCornerShape(4.dp))
                        )
                    }
                    Text(
                        text = message.sender.ifBlank { "Pengirim Tidak Dikenal" },
                        style = MaterialTheme.typography.titleMedium,
                        color = TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                Text(
                    text = timeLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
            }

            // OTP highlight pill when enabled & real OTP detected
            if (otpHighlightEnabled && otpCode != null) {
                Surface(
                    shape = RoundedCornerShape(12.dp),
                    color = PurpleGlowContainer,
                    border = BorderStroke(1.dp, ElectricPurple.copy(alpha = 0.45f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Security,
                                contentDescription = null,
                                tint = SoftLavender,
                                modifier = Modifier.size(18.dp)
                            )
                            Column {
                                Text(
                                    text = "OTP TERDETEKSI",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = SoftLavender
                                )
                                Text(
                                    text = if (revealOtp) otpCode else OtpDetector.maskOtp(otpCode),
                                    style = MaterialTheme.typography.titleLarge.copy(
                                        fontFamily = MonoFontFamily,
                                        fontWeight = FontWeight.Bold
                                    ),
                                    color = TextPrimary
                                )
                            }
                        }
                        Row {
                            IconButton(
                                onClick = { revealOtp = !revealOtp },
                                modifier = Modifier.testTag("toggle_otp_visibility_${message.id}")
                            ) {
                                Icon(
                                    imageVector = if (revealOtp) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                    contentDescription = if (revealOtp) "Sembunyikan OTP" else "Tampilkan OTP",
                                    tint = SoftLavender,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                            IconButton(
                                onClick = {
                                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                    val clip = ClipData.newPlainText("OTP", otpCode)
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        clip.description.extras = PersistableBundle().apply {
                                            putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                                        }
                                    }
                                    cm?.setPrimaryClip(clip)
                                    onCopiedOtp(otpCode)
                                },
                                modifier = Modifier.testTag("copy_otp_${message.id}")
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.ContentCopy,
                                    contentDescription = "Salin kode OTP",
                                    tint = SapphireBlue,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                        }
                    }
                }
            }

            // Message Body with Privacy Blur Toggle
            Text(
                text = if (revealBody) message.body else "Isi SMS disembunyikan untuk menjaga privasi. Ketuk ikon mata untuk membaca.",
                style = MaterialTheme.typography.bodyMedium,
                color = if (revealBody) TextSecondary else TextTertiary
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.weight(1f)
                ) {
                    Text(
                        text = message.recipientNumber,
                        style = MaterialTheme.typography.labelSmall,
                        color = TextTertiary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    if (isReplacedOldNumber) {
                        StatusPill(label = "Nomor Lama", tone = StatusTone.INACTIVE)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (hidePreview) {
                        IconButton(onClick = { revealBody = !revealBody }) {
                            Icon(
                                imageVector = if (revealBody) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility,
                                contentDescription = if (revealBody) "Sembunyikan isi SMS" else "Lihat isi SMS",
                                tint = TextSecondary,
                                modifier = Modifier.size(19.dp)
                            )
                        }
                    }
                    IconButton(onClick = onToggleRead) {
                        Icon(
                            imageVector = if (message.read) Icons.Rounded.MarkEmailUnread else Icons.Rounded.MarkEmailRead,
                            contentDescription = if (message.read) "Tandai belum dibaca" else "Tandai dibaca",
                            tint = TextSecondary,
                            modifier = Modifier.size(19.dp)
                        )
                    }
                    IconButton(onClick = onTogglePinned) {
                        Icon(
                            imageVector = Icons.Rounded.PushPin,
                            contentDescription = if (message.pinned) "Lepas sematan" else "Sematkan SMS",
                            tint = if (message.pinned) ElectricPurple else TextSecondary,
                            modifier = Modifier.size(19.dp)
                        )
                    }
                    IconButton(onClick = onToggleArchived) {
                        Icon(
                            imageVector = if (message.archived) Icons.Rounded.Unarchive else Icons.Rounded.Archive,
                            contentDescription = if (message.archived) "Kembalikan ke inbox" else "Arsipkan ke riwayat",
                            tint = SapphireBlue,
                            modifier = Modifier.size(19.dp)
                        )
                    }
                    IconButton(onClick = onDelete) {
                        Icon(
                            imageVector = Icons.Rounded.DeleteOutline,
                            contentDescription = "Hapus pesan SMS",
                            tint = StatusExpiredRose,
                            modifier = Modifier.size(19.dp)
                        )
                    }
                }
            }
        }
    }
}
