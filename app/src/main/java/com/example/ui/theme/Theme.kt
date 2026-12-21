package com.example.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp

private val PrivateNumberDarkColorScheme = darkColorScheme(
    primary = ElectricPurple,
    onPrimary = TextPrimary,
    primaryContainer = PurpleGlowContainer,
    onPrimaryContainer = SoftLavender,
    secondary = SapphireBlue,
    onSecondary = TextPrimary,
    secondaryContainer = BlueGlowContainer,
    onSecondaryContainer = IceBlue,
    tertiary = StatusActiveGreen,
    onTertiary = ObsidianVoid,
    tertiaryContainer = StatusActiveContainer,
    onTertiaryContainer = StatusActiveGreen,
    background = ObsidianVoid,
    onBackground = TextPrimary,
    surface = ObsidianSurface,
    onSurface = TextPrimary,
    surfaceVariant = ObsidianCard,
    onSurfaceVariant = TextSecondary,
    surfaceContainerLowest = ObsidianVoid,
    surfaceContainerLow = ObsidianSurface,
    surfaceContainer = ObsidianCard,
    surfaceContainerHigh = ObsidianCardElevated,
    surfaceContainerHighest = ObsidianCardElevated,
    outline = ObsidianBorder,
    outlineVariant = ObsidianBorderSubtle,
    error = StatusExpiredRose,
    onError = TextPrimary,
    errorContainer = StatusExpiredContainer,
    onErrorContainer = StatusExpiredRose
)

val AppShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(22.dp),
    extraLarge = RoundedCornerShape(28.dp)
)

@Composable
fun PrivateNumber62Theme(
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = PrivateNumberDarkColorScheme,
        typography = AppTypography,
        shapes = AppShapes,
        content = content
    )
}
