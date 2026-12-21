package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AddCircleOutline
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CloudDone
import androidx.compose.material.icons.rounded.DeveloperBoard
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.SimCard
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.data.functions.NumberRequestCallableHelper
import com.example.data.model.NumberRequest
import com.example.data.model.NumberStatus
import com.example.data.model.RequestStatus
import com.example.data.model.SmsMessage
import com.example.data.model.UserProfile
import com.example.data.model.VirtualNumber
import com.example.data.otp.OtpDetector
import com.example.ui.components.BrandHeaderBadge
import com.example.ui.components.GradientActionButton
import com.example.ui.components.ObsidianGlassCard
import com.example.ui.components.SectionHeading
import com.example.ui.components.StatusPill
import com.example.ui.components.StatusTone
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.MonoFontFamily
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.PurpleGlowContainer
import com.example.ui.theme.SapphireBlue
import com.example.ui.theme.StatusActiveGreen
import com.example.ui.theme.StatusExpiredRose
import com.example.ui.theme.StatusInactiveAmber
import com.example.ui.theme.StatusInactiveContainer
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.TextTertiary
import com.example.ui.viewmodel.RequestSubmissionState
import com.example.ui.viewmodel.UiState
import java.text.SimpleDateFormat
import java.util.Locale

@Composable
fun DashboardScreen(
    displayName: String,
    profileState: UiState<UserProfile?>,
    numbersState: UiState<List<VirtualNumber>>,
    requestsState: UiState<List<NumberRequest>>,
    messagesState: UiState<List<SmsMessage>>,
    requestSubmissionState: RequestSubmissionState,
    isBusy: Boolean,
    onRequestNumberClick: () -> Unit,
    onOpenAdapterSheet: () -> Unit,
    onCancelRequest: (String) -> Unit,
    onDismissSubmissionBanner: () -> Unit,
    onOpenInboxClick: () -> Unit
) {
    val profile = (profileState as? UiState.Success)?.data
    val maskNumbers = profile?.maskNumbersOnDashboard ?: false

    val numbers = (numbersState as? UiState.Success)?.data.orEmpty()
    val requests = (requestsState as? UiState.Success)?.data.orEmpty()
    val messages = (messagesState as? UiState.Success)?.data.orEmpty()

    val activeCount = numbers.count { it.parsedStatus == NumberStatus.ACTIVE }
    val inactiveCount = numbers.count { it.parsedStatus == NumberStatus.INACTIVE }
    val expiredCount = numbers.count { it.parsedStatus == NumberStatus.EXPIRED }
    val otpCount = messages.count { it.hasOtp }

    Box(
        modifier = Modifier.fillMaxSize(),
        contentAlignment = Alignment.TopCenter
    ) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 720.dp),
            contentPadding = PaddingValues(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    BrandHeaderBadge()
                    StatusPill(label = "SYNC AKTIF", tone = StatusTone.ACTIVE)
                }
            }

            item {
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = "Halo, ${displayName.ifBlank { "Pemilik Akun" }}",
                        style = MaterialTheme.typography.headlineMedium,
                        color = TextPrimary
                    )
                    Text(
                        text = "Ringkasan nomor virtual Indonesia (+62) dan keamanan akun Anda.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary
                    )
                }
            }

            // Hero Status Card (Obsidian + Electric Purple/Blue gradient rim)
            item {
                Surface(
                    shape = RoundedCornerShape(24.dp),
                    color = ObsidianCard,
                    border = BorderStroke(
                        1.2.dp,
                        Brush.linearGradient(
                            listOf(ElectricPurple.copy(alpha = 0.7f), SapphireBlue.copy(alpha = 0.6f))
                        )
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(
                                Brush.radialGradient(
                                    colors = listOf(
                                        PurpleGlowContainer.copy(alpha = 0.85f),
                                        ObsidianCard
                                    )
                                )
                            )
                            .padding(20.dp)
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.SimCard,
                                        contentDescription = null,
                                        tint = ElectricPurple,
                                        modifier = Modifier.size(20.dp)
                                    )
                                    Text(
                                        text = "STATUS NOMOR +62",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = TextSecondary
                                    )
                                }
                                StatusPill(
                                    label = if (activeCount > 0) "TERHUBUNG" else "PROVIDER_NOT_CONFIGURED",
                                    tone = if (activeCount > 0) StatusTone.ACTIVE else StatusTone.INACTIVE
                                )
                            }

                            if (numbersState is UiState.Loading) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                                ) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(22.dp),
                                        color = ElectricPurple,
                                        strokeWidth = 2.dp
                                    )
                                    Text(
                                        text = "Memeriksa alokasi nomor dari backend...",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = TextSecondary
                                    )
                                }
                            } else if (numbers.isEmpty()) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(14.dp)
                                ) {
                                    Image(
                                        painter = painterResource(id = R.drawable.img_empty_vault_1797865375054),
                                        contentDescription = "Ilustrasi vault nomor virtual belum tersedia",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(84.dp)
                                            .clip(RoundedCornerShape(16.dp))
                                    )
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(4.dp)
                                    ) {
                                        Text(
                                            text = stringResource(R.string.provider_unavailable_title),
                                            style = MaterialTheme.typography.titleMedium,
                                            color = TextPrimary
                                        )
                                        Text(
                                            text = stringResource(R.string.provider_unavailable_body),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = TextSecondary
                                        )
                                    }
                                }
                            } else {
                                val primaryNumber = numbers.first()
                                val displayNum = if (maskNumbers) {
                                    OtpDetector.maskIndonesianNumber(primaryNumber.e164Number)
                                } else {
                                    primaryNumber.e164Number
                                }
                                Text(
                                    text = displayNum,
                                    style = MaterialTheme.typography.headlineLarge.copy(
                                        fontFamily = MonoFontFamily
                                    ),
                                    color = TextPrimary
                                )
                                Text(
                                    text = "${primaryNumber.providerName} • ${primaryNumber.parsedType.labelId}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = TextSecondary
                                )
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(10.dp)
                            ) {
                                GradientActionButton(
                                    text = stringResource(R.string.cta_request_number),
                                    onClick = onRequestNumberClick,
                                    icon = Icons.Rounded.AddCircleOutline,
                                    enabled = !isBusy,
                                    testTag = "request_number_button",
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedButton(
                                    onClick = onOpenAdapterSheet,
                                    modifier = Modifier
                                        .height(52.dp)
                                        .testTag("open_adapter_docs_button"),
                                    shape = RoundedCornerShape(14.dp),
                                    border = BorderStroke(1.dp, ObsidianBorder)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.DeveloperBoard,
                                        contentDescription = "Lihat detail adapter penyedia",
                                        tint = SapphireBlue,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Live Callable Function submission feedback card
            if (requestSubmissionState !is RequestSubmissionState.Idle) {
                item {
                    CallableSubmissionBanner(
                        state = requestSubmissionState,
                        onDismiss = onDismissSubmissionBanner
                    )
                }
            }

            // Metric Grid (Aktif, Tidak Aktif, Kedaluwarsa, OTP)
            item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        StatusMetricCard(
                            label = "Aktif",
                            count = activeCount,
                            accent = StatusActiveGreen,
                            modifier = Modifier.weight(1f)
                        )
                        StatusMetricCard(
                            label = "Tidak Aktif",
                            count = inactiveCount,
                            accent = StatusInactiveAmber,
                            modifier = Modifier.weight(1f)
                        )
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        StatusMetricCard(
                            label = "Kedaluwarsa",
                            count = expiredCount,
                            accent = StatusExpiredRose,
                            modifier = Modifier.weight(1f)
                        )
                        StatusMetricCard(
                            label = "OTP Terdeteksi",
                            count = otpCount,
                            accent = ElectricPurple,
                            modifier = Modifier.weight(1f),
                            onClick = onOpenInboxClick
                        )
                    }
                }
            }

            // Policy Guard Banner
            item {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = StatusInactiveContainer.copy(alpha = 0.65f),
                    border = BorderStroke(1.dp, StatusInactiveAmber.copy(alpha = 0.3f)),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.WarningAmber,
                            contentDescription = null,
                            tint = StatusInactiveAmber,
                            modifier = Modifier.size(20.dp)
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "Kebijakan Nomor Eksklusif & WhatsApp",
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                            Text(
                                text = "Nomor publik tidak diintegrasikan. Nomor sementara tidak diklaim permanen dan tidak disarankan untuk WhatsApp pribadi.",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }
                }
            }

            // Error States if any
            if (numbersState is UiState.Error) {
                item {
                    ErrorBanner(message = numbersState.message)
                }
            }

            // Active virtual numbers list
            if (numbers.isNotEmpty()) {
                item {
                    SectionHeading(
                        title = "Nomor Virtual Anda",
                        subtitle = "Hanya dialokasikan oleh backend Cloudflare Workers resmi"
                    )
                }
                items(numbers, key = { it.id }) { number ->
                    VirtualNumberRowCard(
                        number = number,
                        maskDigits = maskNumbers
                    )
                }
            }

            // Requests Queue
            item {
                SectionHeading(
                    title = "Antrean Permintaan Nomor",
                    subtitle = if (requests.isEmpty()) "Belum ada pengajuan tercatat"
                    else "${requests.size} permintaan tersimpan di akun Anda",
                    trailing = {
                        TextButton(
                            onClick = onOpenAdapterSheet,
                            modifier = Modifier.testTag("adapter_info_text_button")
                        ) {
                            Text("Adapter", color = SapphireBlue)
                        }
                    }
                )
            }

            if (requestsState is UiState.Loading) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 20.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = ElectricPurple, strokeWidth = 2.dp)
                    }
                }
            } else if (requestsState is UiState.Error) {
                item {
                    ErrorBanner(message = requestsState.message)
                }
            } else if (requests.isEmpty()) {
                item {
                    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(40.dp)
                                    .background(ObsidianCardElevated, CircleShape),
                                contentAlignment = Alignment.Center
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Lock,
                                    contentDescription = null,
                                    tint = ElectricPurple,
                                    modifier = Modifier.size(20.dp)
                                )
                            }
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "Belum Ada Pengajuan",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = TextPrimary
                                )
                                Text(
                                    text = "Tekan \"Ajukan Nomor +62\" untuk mencatat permintaan resmi ke antrean adapter backend.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = TextSecondary
                                )
                            }
                        }
                    }
                }
            } else {
                items(requests.take(5), key = { it.id }) { req ->
                    NumberRequestCard(
                        request = req,
                        onCancel = { onCancelRequest(req.id) }
                    )
                }
            }

            // Footer backend trust strip
            item {
                ObsidianGlassCard(
                    backgroundColor = ObsidianCardElevated.copy(alpha = 0.6f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.CloudDone,
                            contentDescription = null,
                            tint = SapphireBlue,
                            modifier = Modifier.size(20.dp)
                        )
                        Text(
                            text = "Seluruh API key penyedia disimpan di Cloudflare Workers Secrets. Database D1 membatasi akses berdasarkan UID dari Firebase ID Token terverifikasi.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                }
                Spacer(modifier = Modifier.height(12.dp))
            }
        }
    }
}

@Composable
private fun StatusMetricCard(
    label: String,
    count: Int,
    accent: Color,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null
) {
    ObsidianGlassCard(
        modifier = modifier,
        onClick = onClick,
        borderColor = accent.copy(alpha = 0.25f)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = count.toString(),
                    style = MaterialTheme.typography.headlineMedium.copy(
                        fontFamily = MonoFontFamily,
                        fontWeight = FontWeight.Bold
                    ),
                    color = TextPrimary
                )
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary,
                    maxLines = 1
                )
            }
            Box(
                modifier = Modifier
                    .size(10.dp)
                    .background(accent, CircleShape)
            )
        }
    }
}

@Composable
private fun VirtualNumberRowCard(
    number: VirtualNumber,
    maskDigits: Boolean
) {
    val statusTone = when (number.parsedStatus) {
        NumberStatus.ACTIVE -> StatusTone.ACTIVE
        NumberStatus.INACTIVE -> StatusTone.INACTIVE
        NumberStatus.EXPIRED -> StatusTone.EXPIRED
    }
    val formattedNumber = if (maskDigits) {
        OtpDetector.maskIndonesianNumber(number.e164Number)
    } else {
        number.e164Number
    }
    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = formattedNumber,
                    style = MaterialTheme.typography.titleLarge.copy(fontFamily = MonoFontFamily),
                    color = TextPrimary
                )
                Text(
                    text = "${number.providerName} • ${number.parsedType.labelId}",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
                if (number.exclusive) {
                    Text(
                        text = "Eksklusif • Tidak digunakan bersama",
                        style = MaterialTheme.typography.labelSmall,
                        color = SapphireBlue
                    )
                }
                val smsLabel = if (number.inboundSmsSupported) "SMS Masuk: Didukung" else "SMS Masuk: Belum Terverifikasi"
                val expiryStr = number.expiresAt?.toDate()?.let {
                    SimpleDateFormat("dd MMM yyyy", Locale.forLanguageTag("id-ID")).format(it)
                } ?: "Tanpa masa berlaku tercatat"
                Text(
                    text = "$smsLabel • WA: ${number.parsedWhatsappStatus.labelId}",
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
                Text(
                    text = "Masa berlaku: $expiryStr",
                    style = MaterialTheme.typography.labelSmall,
                    color = TextTertiary
                )
            }
            StatusPill(label = number.parsedStatus.labelId, tone = statusTone)
        }
    }
}

@Composable
fun NumberRequestCard(
    request: NumberRequest,
    onCancel: (() -> Unit)? = null
) {
    val tone = when (request.parsedStatus) {
        RequestStatus.PENDING_PROVIDER -> StatusTone.BLUE
        RequestStatus.PROCESSING -> StatusTone.PURPLE
        RequestStatus.PROVIDER_NOT_CONFIGURED -> StatusTone.INACTIVE
        RequestStatus.UNAVAILABLE -> StatusTone.INACTIVE
        RequestStatus.CANCELLED -> StatusTone.EXPIRED
        RequestStatus.FULFILLED -> StatusTone.ACTIVE
    }
    val dateStr = request.createdAt?.toDate()?.let {
        SimpleDateFormat("dd MMM yyyy, HH:mm", Locale.forLanguageTag("id-ID")).format(it)
    } ?: "Baru saja"

    ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top
        ) {
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                StatusPill(label = request.parsedStatus.labelId, tone = tone)
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = request.purpose,
                    style = MaterialTheme.typography.titleSmall,
                    color = TextPrimary
                )
                Text(
                    text = "${request.parsedPreferredType.labelId} • $dateStr",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
                if (!request.statusNote.isNullOrBlank()) {
                    Text(
                        text = request.statusNote,
                        style = MaterialTheme.typography.bodySmall,
                        color = TextTertiary
                    )
                }
            }
            if (request.parsedStatus == RequestStatus.PENDING_PROVIDER && onCancel != null) {
                IconButton(
                    onClick = onCancel,
                    modifier = Modifier.testTag("cancel_request_button_${request.id}")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Cancel,
                        contentDescription = "Batalkan permintaan nomor",
                        tint = StatusExpiredRose,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }
        }
    }
}

@Composable
private fun CallableSubmissionBanner(
    state: RequestSubmissionState,
    onDismiss: () -> Unit
) {
    when (state) {
        RequestSubmissionState.Idle -> Unit
        RequestSubmissionState.Submitting -> {
            ObsidianGlassCard(
                borderColor = ElectricPurple.copy(alpha = 0.5f),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("callable_submitting_banner")
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        color = ElectricPurple,
                        strokeWidth = 2.dp
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = "Menghubungi Cloudflare Worker…",
                            style = MaterialTheme.typography.titleSmall,
                            color = TextPrimary
                        )
                        Text(
                            text = "Mengirim permintaan requestIndonesianNumber dengan Firebase ID Token terverifikasi.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                    }
                }
            }
        }

        is RequestSubmissionState.Responded -> {
            val result = state.result
            val tone = when (result.status) {
                RequestStatus.PENDING_PROVIDER -> StatusTone.BLUE
                RequestStatus.PROCESSING -> StatusTone.PURPLE
                RequestStatus.PROVIDER_NOT_CONFIGURED -> StatusTone.INACTIVE
                RequestStatus.UNAVAILABLE -> StatusTone.INACTIVE
                RequestStatus.CANCELLED -> StatusTone.EXPIRED
                RequestStatus.FULFILLED -> StatusTone.ACTIVE
            }
            val border = when (result.status) {
                RequestStatus.FULFILLED -> StatusActiveGreen.copy(alpha = 0.45f)
                RequestStatus.PROCESSING -> ElectricPurple.copy(alpha = 0.45f)
                RequestStatus.PENDING_PROVIDER -> SapphireBlue.copy(alpha = 0.45f)
                RequestStatus.CANCELLED -> StatusExpiredRose.copy(alpha = 0.45f)
                else -> StatusInactiveAmber.copy(alpha = 0.45f)
            }
            ObsidianGlassCard(
                borderColor = border,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("callable_result_banner")
            ) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        StatusPill(label = result.status.labelId, tone = tone)
                        TextButton(onClick = onDismiss) {
                            Text("Tutup", color = TextSecondary)
                        }
                    }
                    Text(
                        text = NumberRequestCallableHelper.formatStatusMessage(result),
                        style = MaterialTheme.typography.bodySmall,
                        color = TextPrimary
                    )
                    Text(
                        text = "ID: ${result.requestId}",
                        style = MaterialTheme.typography.labelSmall.copy(fontFamily = MonoFontFamily),
                        color = TextTertiary
                    )
                }
            }
        }

        is RequestSubmissionState.Failed -> {
            Column(
                modifier = Modifier.testTag("callable_error_banner"),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                ErrorBanner(message = state.message)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End
                ) {
                    TextButton(onClick = onDismiss) {
                        Text("Tutup", color = TextSecondary)
                    }
                }
            }
        }
    }
}

@Composable
fun ErrorBanner(message: String) {
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = StatusExpiredRose.copy(alpha = 0.14f),
        border = BorderStroke(1.dp, StatusExpiredRose.copy(alpha = 0.35f)),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = Icons.Rounded.ErrorOutline,
                contentDescription = null,
                tint = StatusExpiredRose,
                modifier = Modifier.size(20.dp)
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = StatusExpiredRose
            )
        }
    }
}
