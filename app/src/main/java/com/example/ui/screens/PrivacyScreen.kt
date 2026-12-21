package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.DeveloperBoard
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Policy
import androidx.compose.material.icons.rounded.Security
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.data.model.UserProfile
import com.example.ui.components.ObsidianGlassCard
import com.example.ui.components.SectionHeading
import com.example.ui.components.StatusPill
import com.example.ui.components.StatusTone
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.MonoFontFamily
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianBorderSubtle
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.PurpleGlowContainer
import com.example.ui.theme.SapphireBlue
import com.example.ui.theme.SoftLavender
import com.example.ui.theme.StatusExpiredRose
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.TextTertiary
import com.example.ui.viewmodel.UiState

@Composable
fun PrivacyScreen(
    uid: String,
    displayName: String,
    email: String,
    profileState: UiState<UserProfile?>,
    isBusy: Boolean,
    onUpdatePrivacy: (
        maskOtpByDefault: Boolean,
        maskNumbersOnDashboard: Boolean,
        hideMessagePreview: Boolean,
        autoDeleteDays: Long,
        otpHighlightEnabled: Boolean,
        privacyAuditEnabled: Boolean
    ) -> Unit,
    onOpenAdapterSheet: () -> Unit,
    onSignOutClick: () -> Unit
) {
    val profile = (profileState as? UiState.Success)?.data
    val maskOtp = profile?.maskOtpByDefault ?: true
    val maskNumbers = profile?.maskNumbersOnDashboard ?: false
    val hidePreview = profile?.hideMessagePreview ?: true
    val autoDeleteDays = profile?.autoDeleteDays ?: 30L
    val otpHighlight = profile?.otpHighlightEnabled ?: true
    val privacyAudit = profile?.privacyAuditEnabled ?: true

    val retentionOptions = listOf(
        0L to "Manual",
        7L to "7 Hari",
        30L to "30 Hari",
        90L to "90 Hari"
    )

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
                SectionHeading(
                    title = "Privasi & Akun",
                    subtitle = "Kontrol visibilitas OTP, retensi SMS, dan keamanan UID"
                )
            }

            // Account card
            item {
                ObsidianGlassCard(
                    borderColor = ElectricPurple.copy(alpha = 0.4f),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(52.dp)
                                .background(
                                    Brush.linearGradient(listOf(ElectricPurple, SapphireBlue)),
                                    CircleShape
                                ),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.AccountCircle,
                                contentDescription = "Avatar akun pengguna",
                                tint = TextPrimary,
                                modifier = Modifier.size(30.dp)
                            )
                        }
                        Column(
                            modifier = Modifier.weight(1f),
                            verticalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            Text(
                                text = displayName.ifBlank { "Pengguna Privat" },
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                                color = TextPrimary
                            )
                            Text(
                                text = email.ifBlank { "Akun Google terverifikasi" },
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                            Text(
                                text = "UID: ${uid.take(14)}…",
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = MonoFontFamily),
                                color = TextTertiary
                            )
                        }
                        StatusPill(label = "AMAN", tone = StatusTone.ACTIVE)
                    }
                }
            }

            // Privacy Toggles
            item {
                ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Lock,
                                contentDescription = null,
                                tint = ElectricPurple,
                                modifier = Modifier.size(18.dp)
                            )
                            Text(
                                text = "Perlindungan Data & OTP",
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                        }
                        Spacer(modifier = Modifier.height(6.dp))

                        PrivacyToggleRow(
                            title = "Sembunyikan Kode OTP Default",
                            subtitle = "Kode OTP ditutupi hingga Anda menekan ikon mata.",
                            checked = maskOtp,
                            enabled = !isBusy,
                            testTag = "toggle_mask_otp",
                            onCheckedChange = {
                                onUpdatePrivacy(it, maskNumbers, hidePreview, autoDeleteDays, otpHighlight, privacyAudit)
                            }
                        )
                        HorizontalDivider(color = ObsidianBorderSubtle)

                        PrivacyToggleRow(
                            title = "Samarkan Nomor di Beranda",
                            subtitle = "Menampilkan +62812••••890 pada ringkasan dashboard.",
                            checked = maskNumbers,
                            enabled = !isBusy,
                            testTag = "toggle_mask_numbers",
                            onCheckedChange = {
                                onUpdatePrivacy(maskOtp, it, hidePreview, autoDeleteDays, otpHighlight, privacyAudit)
                            }
                        )
                        HorizontalDivider(color = ObsidianBorderSubtle)

                        PrivacyToggleRow(
                            title = "Sembunyikan Pratinjau Isi SMS",
                            subtitle = "Isi pesan tidak langsung terlihat di daftar inbox.",
                            checked = hidePreview,
                            enabled = !isBusy,
                            testTag = "toggle_hide_preview",
                            onCheckedChange = {
                                onUpdatePrivacy(maskOtp, maskNumbers, it, autoDeleteDays, otpHighlight, privacyAudit)
                            }
                        )
                        HorizontalDivider(color = ObsidianBorderSubtle)

                        PrivacyToggleRow(
                            title = "Deteksi & Penandaan OTP Otomatis",
                            subtitle = "Soroti kode verifikasi 4–8 digit dari pesan masuk asli.",
                            checked = otpHighlight,
                            enabled = !isBusy,
                            testTag = "toggle_otp_highlight",
                            onCheckedChange = {
                                onUpdatePrivacy(maskOtp, maskNumbers, hidePreview, autoDeleteDays, it, privacyAudit)
                            }
                        )
                        HorizontalDivider(color = ObsidianBorderSubtle)

                        PrivacyToggleRow(
                            title = "Catat Log Audit Privasi",
                            subtitle = "Simpan riwayat perubahan privasi & permintaan nomor.",
                            checked = privacyAudit,
                            enabled = !isBusy,
                            testTag = "toggle_privacy_audit",
                            onCheckedChange = {
                                onUpdatePrivacy(maskOtp, maskNumbers, hidePreview, autoDeleteDays, otpHighlight, it)
                            }
                        )
                    }
                }
            }

            // Retention selector
            item {
                ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Policy,
                                contentDescription = null,
                                tint = SapphireBlue,
                                modifier = Modifier.size(18.dp)
                            )
                            Text(
                                text = "Kebijakan Retensi Riwayat SMS",
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                        }
                        Text(
                            text = "Preferensi masa simpan riwayat SMS untuk pembersihan terjadwal di backend.",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            retentionOptions.forEach { (days, label) ->
                                FilterChip(
                                    selected = autoDeleteDays == days,
                                    onClick = {
                                        onUpdatePrivacy(maskOtp, maskNumbers, hidePreview, days, otpHighlight, privacyAudit)
                                    },
                                    label = { Text(label) },
                                    colors = FilterChipDefaults.filterChipColors(
                                        selectedContainerColor = PurpleGlowContainer,
                                        selectedLabelColor = SoftLavender,
                                        containerColor = ObsidianCard,
                                        labelColor = TextSecondary
                                    ),
                                    border = FilterChipDefaults.filterChipBorder(
                                        enabled = true,
                                        selected = autoDeleteDays == days,
                                        borderColor = ObsidianBorder,
                                        selectedBorderColor = ElectricPurple
                                    ),
                                    modifier = Modifier.testTag("retention_chip_$days")
                                )
                            }
                        }
                    }
                }
            }

            // Backend & Rules Transparency
            item {
                ObsidianGlassCard(
                    onClick = onOpenAdapterSheet,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("privacy_adapter_card")
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.DeveloperBoard,
                            contentDescription = null,
                            tint = SapphireBlue,
                            modifier = Modifier.size(24.dp)
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "Dokumentasi Adapter Backend & API Key",
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                            Text(
                                text = "Lihat status penyedia resmi +62 & aturan penyimpanan secret backend.",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }
                }
            }

            // Verified Security Summary
            item {
                ObsidianGlassCard(modifier = Modifier.fillMaxWidth()) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.VerifiedUser,
                                contentDescription = null,
                                tint = ElectricPurple,
                                modifier = Modifier.size(18.dp)
                            )
                            Text(
                                text = "Jaminan Keamanan Aktif",
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                        }
                        SecurityBullet("Cloudflare Worker memverifikasi Firebase ID Token & mengisolasi data D1 per UID.")
                        SecurityBullet("Klien tidak diizinkan membuat nomor virtual atau SMS/OTP palsu.")
                        SecurityBullet("Tidak ada API key penyedia atau service account di APK Android.")
                    }
                }
            }

            // Sign Out Button
            item {
                OutlinedButton(
                    onClick = onSignOutClick,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(52.dp)
                        .testTag("sign_out_button"),
                    shape = RoundedCornerShape(14.dp),
                    border = BorderStroke(1.dp, StatusExpiredRose.copy(alpha = 0.5f)),
                    colors = ButtonDefaults.outlinedButtonColors(
                        contentColor = StatusExpiredRose
                    )
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.Logout,
                        contentDescription = null,
                        modifier = Modifier.size(20.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "Keluar dari Akun",
                        style = MaterialTheme.typography.labelLarge
                    )
                }
                Spacer(modifier = Modifier.height(16.dp))
            }
        }
    }
}

@Composable
private fun PrivacyToggleRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    enabled: Boolean,
    testTag: String,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(text = title, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
            Text(text = subtitle, style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        }
        Switch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            colors = SwitchDefaults.colors(
                checkedThumbColor = TextPrimary,
                checkedTrackColor = ElectricPurple,
                uncheckedThumbColor = TextSecondary,
                uncheckedTrackColor = ObsidianCard
            ),
            modifier = Modifier.testTag(testTag)
        )
    }
}

@Composable
private fun SecurityBullet(text: String) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Icon(
            imageVector = Icons.Rounded.Security,
            contentDescription = null,
            tint = SapphireBlue,
            modifier = Modifier.size(14.dp)
        )
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = TextSecondary
        )
    }
}
