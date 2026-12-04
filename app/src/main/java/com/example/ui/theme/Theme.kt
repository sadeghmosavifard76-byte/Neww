package com.example.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

private val LightLeatherColorScheme = lightColorScheme(
    primary = CognacPrimary,
    onPrimary = OnCognacPrimary,
    primaryContainer = CognacContainer,
    onPrimaryContainer = OnCognacContainer,
    secondary = EspressoSecondary,
    onSecondary = OnEspressoSecondary,
    secondaryContainer = EspressoContainer,
    onSecondaryContainer = OnEspressoContainer,
    tertiary = BrassGoldTertiary,
    onTertiary = OnBrassGoldTertiary,
    tertiaryContainer = BrassGoldContainer,
    onTertiaryContainer = OnBrassGoldTertiaryContainer,
    background = ParchmentBackground,
    onBackground = OnParchmentBackground,
    surface = ParchmentSurface,
    onSurface = OnParchmentSurface,
    surfaceVariant = ParchmentSurfaceVariant,
    onSurfaceVariant = OnParchmentSurfaceVariant,
    outline = LeatherOutline,
    outlineVariant = LeatherOutlineVariant,
    error = LeatherError,
    onError = OnLeatherError,
    errorContainer = LeatherErrorContainer,
    onErrorContainer = OnLeatherErrorContainer
)

private val DarkLeatherColorScheme = darkColorScheme(
    primary = CognacPrimaryDark,
    onPrimary = OnCognacPrimaryDark,
    primaryContainer = CognacContainerDark,
    onPrimaryContainer = OnCognacContainerDark,
    secondary = EspressoSecondaryDark,
    onSecondary = OnEspressoSecondaryDark,
    secondaryContainer = EspressoContainerDark,
    onSecondaryContainer = OnEspressoContainerDark,
    tertiary = BrassGoldTertiaryDark,
    onTertiary = OnBrassGoldTertiaryDark,
    tertiaryContainer = BrassGoldContainerDark,
    onTertiaryContainer = OnBrassGoldTertiaryContainerDark,
    background = SmokedWalnutBackground,
    onBackground = OnSmokedWalnutBackground,
    surface = SmokedWalnutSurface,
    onSurface = OnSmokedWalnutSurface,
    surfaceVariant = SmokedWalnutSurfaceVariant,
    onSurfaceVariant = OnSmokedWalnutSurfaceVariant,
    outline = LeatherOutlineDark,
    outlineVariant = LeatherOutlineVariantDark,
    error = LeatherError,
    onError = OnLeatherError,
    errorContainer = LeatherErrorContainer,
    onErrorContainer = OnLeatherErrorContainer
)

val CharmYarShapes = Shapes(
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(28.dp)
)

@Composable
fun CharmYarTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit
) {
    val colorScheme = if (darkTheme) DarkLeatherColorScheme else LightLeatherColorScheme

    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Rtl) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = Typography,
            shapes = CharmYarShapes,
            content = content
        )
    }
}
