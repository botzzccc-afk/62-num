package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.example.data.adapter.AdapterEligibility
import com.example.data.adapter.NumberProviderRegistry
import com.example.data.model.PreferredNumberType
import com.example.ui.components.GradientActionButton
import com.example.ui.components.ObsidianGlassCard
import com.example.ui.components.StatusPill
import com.example.ui.components.StatusTone
import com.example.ui.theme.ElectricPurple
import com.example.ui.theme.MonoFontFamily
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.SapphireBlue
import com.example.ui.theme.StatusInactiveAmber
import com.example.ui.theme.StatusInactiveContainer
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.TextTertiary

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RequestNumberBottomSheet(
    isBusy: Boolean,
    onDismiss: () -> Unit,
    onSubmit: (PreferredNumberType, String, String) -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var selectedType by remember { mutableStateOf(PreferredNumberType.PERMANENT_FREE) }
    var purpose by remember { mutableStateOf("Verifikasi akun layanan pribadi") }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = ObsidianCardElevated
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Text(
                text = "Ajukan Nomor Virtual +62",
                style = MaterialTheme.typography.headlineMedium,
                color = TextPrimary
            )
            Surface(
                shape = RoundedCornerShape(14.dp),
                color = StatusInactiveContainer,
                border = BorderStroke(1.dp, StatusInactiveAmber.copy(alpha = 0.35f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.Top
                ) {
                    Icon(
                        imageVector = Icons.Rounded.WarningAmber,
                        contentDescription = null,
                        tint = StatusInactiveAmber,
                        modifier = Modifier.size(20.dp)
                    )
                    Text(
                        text = "Permintaan dikirim melalui HTTPS ke Cloudflare Worker (requestIndonesianNumber) dengan Firebase ID Token. Jika penyedia resmi belum tersedia, backend mengembalikan status PROVIDER_NOT_CONFIGURED tanpa nomor simulasi.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextPrimary
                    )
                }
            }

            Text(
                text = "Pilih Kategori Nomor",
                style = MaterialTheme.typography.titleSmall,
                color = TextPrimary
            )

            PreferredNumberType.entries.forEach { option ->
                val selected = selectedType == option
                ObsidianGlassCard(
                    backgroundColor = if (selected) ObsidianCard else ObsidianCardElevated,
                    borderColor = if (selected) ElectricPurple else ObsidianBorder,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { selectedType = option }
                        .testTag("select_type_${option.name.lowercase()}")
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        RadioButton(
                            selected = selected,
                            onClick = { selectedType = option },
                            colors = RadioButtonDefaults.colors(
                                selectedColor = ElectricPurple,
                                unselectedColor = TextSecondary
                            )
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = option.labelId,
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary
                            )
                            Text(
                                text = option.subtitleId,
                                style = MaterialTheme.typography.bodySmall,
                                color = TextSecondary
                            )
                        }
                    }
                }
            }

            OutlinedTextField(
                value = purpose,
                onValueChange = { if (it.length <= 120) purpose = it },
                label = { Text("Tujuan Penggunaan (maks. 120 karakter)") },
                supportingText = {
                    Text(
                        "Jangan gunakan nomor publik untuk akun WhatsApp pribadi.",
                        color = TextTertiary
                    )
                },
                singleLine = false,
                maxLines = 3,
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
                    .testTag("request_purpose_input")
            )

            GradientActionButton(
                text = if (isBusy) "Memproses..." else "Ajukan via Backend Resmi",
                icon = Icons.AutoMirrored.Rounded.Send,
                enabled = !isBusy && purpose.trim().length >= 3,
                testTag = "submit_number_request_button",
                onClick = {
                    val adapterKey = if (selectedType == PreferredNumberType.PERMANENT_FREE) {
                        NumberProviderRegistry.ACTIVE_ADAPTER_KEY
                    } else {
                        NumberProviderRegistry.OFFICIAL_DEDICATED_ADAPTER_KEY
                    }
                    onSubmit(selectedType, purpose, adapterKey)
                },
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProviderAdapterBottomSheet(
    onDismiss: () -> Unit
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = ObsidianCardElevated
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text(
                text = "Adapter Penyedia Resmi (+62)",
                style = MaterialTheme.typography.headlineMedium,
                color = TextPrimary
            )
            Text(
                text = "Seluruh API key wajib disimpan di Cloudflare Workers Secrets (lihat backend/cloudflare/README.md). Aplikasi Android tidak memanggil penyedia pihak ketiga secara langsung.",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )

            NumberProviderRegistry.providers.forEach { adapter ->
                val tone = when (adapter.eligibility) {
                    AdapterEligibility.PROVIDER_NOT_CONFIGURED -> StatusTone.INACTIVE
                    AdapterEligibility.CONTRACT_UNBOUND -> StatusTone.BLUE
                    AdapterEligibility.VIRTUAL_NON_SMS -> StatusTone.INACTIVE
                    AdapterEligibility.REJECTED_POLICY -> StatusTone.EXPIRED
                }
                ObsidianGlassCard(
                    backgroundColor = ObsidianCard,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = adapter.name,
                                style = MaterialTheme.typography.titleSmall,
                                color = TextPrimary,
                                modifier = Modifier.weight(1f)
                            )
                            StatusPill(label = adapter.statusLabel, tone = tone)
                        }
                        Text(
                            text = "${adapter.countrySupport} • ${adapter.pricingModel} • ${adapter.ownershipType}",
                            style = MaterialTheme.typography.labelSmall,
                            color = SapphireBlue
                        )
                        Text(
                            text = adapter.detailNote,
                            style = MaterialTheme.typography.bodySmall,
                            color = TextSecondary
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(
                                text = "• Alokasi Khusus: ${if (adapter.canAllocateDedicated) "Ya" else "Tidak"}  • SMS Eksternal (Seluler/PSTN): ${if (adapter.supportsExternalSms) "Didukung" else "Tidak Didukung"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = TextTertiary
                            )
                            Text(
                                text = "• Webhook SMS Masuk: ${if (adapter.supportsInboundSmsWebhook) "Didukung" else "Belum"}  • Signature Webhook: ${if (adapter.webhookSignatureSupported) "Didukung" else "Token Saja"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = TextTertiary
                            )
                            Text(
                                text = "• Kuota Gratis: ${adapter.freeQuotaLabel}  • Lepas Nomor: ${if (adapter.supportsNumberRelease) "Didukung" else "Tidak"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = TextTertiary
                            )
                            Text(
                                text = "• Auto-Replacement +62: ${if (adapter.eligibleForAutoReplacement) "Layak" else "Tidak Layak"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (adapter.eligibleForAutoReplacement) SapphireBlue else TextTertiary
                            )
                        }
                        if (adapter.requiredBackendSecrets.isNotEmpty()) {
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = "Secret Backend: ${adapter.requiredBackendSecrets.joinToString(", ")}",
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = MonoFontFamily),
                                color = TextTertiary
                            )
                        }
                    }
                }
            }
        }
    }
}
