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
    primary = LeatherWalnut,
    onPrimary = Color.White,
    primaryContainer = GoldContainerLight,
    onPrimaryContainer = LeatherEspresso,
    secondary = WarmGold,
    onSecondary = LeatherEspresso,
    secondaryContainer = ParchmentSurface,
    onSecondaryContainer = InkEspresso,
    background = ParchmentBg,
    onBackground = InkEspresso,
    surface = ParchmentBg,
    onSurface = InkEspresso,
    surfaceVariant = ParchmentSurface,
    onSurfaceVariant = InkMuted,
    error = StatusErr,
    onError = Color.White,
    errorContainer = StatusErrBg,
    onErrorContainer = StatusErr,
)

private val EmperorDarkColors = darkColorScheme(
    primary = BrushedGold,
    onPrimary = LeatherEspresso,
    primaryContainer = GoldContainerDark,
    onPrimaryContainer = GoldContainerLight,
    secondary = WarmGold,
    onSecondary = LeatherEspresso,
    secondaryContainer = LeatherCardDark,
    onSecondaryContainer = ParchmentBg,
    background = LeatherEspresso,
    onBackground = ParchmentBg,
    surface = LeatherDarkSurface,
    onSurface = ParchmentBg,
    surfaceVariant = LeatherCardDark,
    onSurfaceVariant = Color(0xFFD2C1B3),
    error = Color(0xFFFF8A7D),
    onError = LeatherEspresso,
    errorContainer = Color(0xFF5A1D17),
    onErrorContainer = Color(0xFFFFDAD4),
)

private val EmperorShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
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
