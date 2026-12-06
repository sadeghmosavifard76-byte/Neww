package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

private val EmperorLightColors = lightColorScheme(
    primary = WineRed,
    onPrimary = WarmWhite,
    primaryContainer = BurgundySoftLight,
    onPrimaryContainer = BurgundyDeep,
    secondary = MatteGold,
    onSecondary = BurgundyDeep,
    secondaryContainer = GoldContainerLight,
    onSecondaryContainer = InkBurgundy,
    tertiary = LeatherRed,
    onTertiary = WarmWhite,
    background = IvoryBg,
    onBackground = InkBurgundy,
    surface = WarmWhite,
    onSurface = InkBurgundy,
    surfaceVariant = IvorySurfaceTint,
    onSurfaceVariant = InkMuted,
    outlineVariant = Color(0xFFE5D8C8),
    error = StatusErr,
    onError = WarmWhite,
    errorContainer = StatusErrBg,
    onErrorContainer = StatusErr,
)

private val EmperorDarkColors = darkColorScheme(
    primary = DarkRoseAccent,
    onPrimary = WarmWhite,
    primaryContainer = BurgundyDeep,
    onPrimaryContainer = BurgundySoftLight,
    secondary = MatteGold,
    onSecondary = BurgundyDeep,
    secondaryContainer = GoldContainerDark,
    onSecondaryContainer = GoldContainerLight,
    tertiary = LeatherRed,
    onTertiary = WarmWhite,
    background = DarkVelvetBg,
    onBackground = IvoryBg,
    surface = DarkVelvetSurface,
    onSurface = IvoryBg,
    surfaceVariant = DarkVelvetCard,
    onSurfaceVariant = Color(0xFFD9C2C8),
    outlineVariant = Color(0xFF4F1F30),
    error = Color(0xFFF06D83),
    onError = DarkVelvetBg,
    errorContainer = Color(0xFF4A1522),
    onErrorContainer = Color(0xFFFFD9E0),
)

private val EmperorShapes = Shapes(
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
)

@Composable
fun EmperorLeatherTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val scheme = if (darkTheme) EmperorDarkColors else EmperorLightColors
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme(
            colorScheme = scheme,
            typography = EmperorTypography,
            shapes = EmperorShapes,
            content = content,
        )
    }
}
