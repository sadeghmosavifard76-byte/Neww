package com.example.ui

import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsTopHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.R
import com.example.data.ConnectionMode
import com.example.ui.theme.BurgundyDeep
import com.example.ui.theme.MatteGold

@Composable
fun EmperorLeatherApp(
    pendingProfilePhone: String? = null,
    onConsumeProfilePhone: () -> Unit = {},
    pendingLiveAction: String? = null,
    onConsumeLiveAction: () -> Unit = {},
    viewModel: EmperorViewModel = viewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var webView by remember { mutableStateOf<WebView?>(null) }
    val statusBarColor = remember(state.topEdgeColorHex) {
        parseHexColorOrDefault(state.topEdgeColorHex, BurgundyDeep)
    }

    BackHandler(enabled = state.canGoBack) {
        webView?.goBack()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .navigationBarsPadding()
            .imePadding(),
    ) {
        // نوار وضعیت سیستم هم‌رنگ هدر وب‌سایت تا اپلیکیشن بدون نوار تکراری، دقیقاً هم‌شکل سایت دیده شود
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .windowInsetsTopHeight(WindowInsets.statusBars)
                .background(statusBarColor),
        )

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
        ) {
            EmperorWebView(
                targetUrl = state.config.activeUrl,
                reloadSignal = state.reloadSignal,
                homeSignal = state.homeSignal,
                onWebViewReady = { webView = it },
                onPageStarted = { viewModel.onPageStarted() },
                onPageFinished = { viewModel.onPageFinished(it) },
                onProgressChanged = { viewModel.onProgressChanged(it) },
                onPageError = { viewModel.onPageError(it) },
                onOpenServerSettings = { viewModel.openServerSheet() },
                onTopEdgeColorChange = { viewModel.setTopEdgeColor(it) },
                pendingProfilePhone = pendingProfilePhone,
                onConsumeProfilePhone = onConsumeProfilePhone,
                pendingLiveAction = pendingLiveAction,
                onConsumeLiveAction = onConsumeLiveAction,
                modifier = Modifier.fillMaxSize(),
            )

            if (state.isLoading && state.progress in 1..99) {
                LinearProgressIndicator(
                    progress = { state.progress / 100f },
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(3.dp)
                        .align(Alignment.TopCenter),
                    color = MatteGold,
                    trackColor = Color.Transparent,
                )
            }

            if (state.hasError) {
                ConnectionErrorOverlay(
                    detail = state.errorDetail,
                    isRemote = state.config.mode == ConnectionMode.REMOTE_SERVER,
                    onRetry = { viewModel.triggerReload() },
                    onSwitchOffline = { viewModel.switchToOfflineMode() },
                    onOpenSettings = { viewModel.openServerSheet() },
                )
            }
        }
    }

    if (state.showServerSheet) {
        ServerSettingsSheet(
            currentConfig = state.config,
            healthResult = state.healthResult,
            onDismiss = { viewModel.dismissServerSheet() },
            onTestConnection = { viewModel.testServer(it) },
            onSave = { mode, url -> viewModel.saveServerConfig(mode, url) },
        )
    }
}

private fun parseHexColorOrDefault(hex: String, fallback: Color): Color {
    return try {
        val parsed = android.graphics.Color.parseColor(hex)
        Color(parsed)
    } catch (_: Exception) {
        fallback
    }
}

@Composable
private fun ConnectionErrorOverlay(
    detail: String,
    isRemote: Boolean,
    onRetry: () -> Unit,
    onSwitchOffline: () -> Unit,
    onOpenSettings: () -> Unit,
) {
    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background.copy(alpha = 0.96f),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(24.dp),
            contentAlignment = Alignment.Center,
        ) {
            Card(
                shape = MaterialTheme.shapes.large,
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Image(
                        painter = painterResource(id = R.drawable.emperor_panel_logo),
                        contentDescription = stringResource(R.string.app_name),
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(64.dp)
                            .clip(RoundedCornerShape(16.dp))
                            .border(BorderStroke(1.2.dp, MatteGold.copy(alpha = 0.75f)), RoundedCornerShape(16.dp)),
                    )
                    Spacer(Modifier.height(2.dp))
                    Icon(
                        imageVector = Icons.Filled.CloudOff,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(36.dp),
                    )
                    Text(
                        text = stringResource(R.string.error_title),
                        style = MaterialTheme.typography.titleMedium,
                        textAlign = TextAlign.Center,
                    )
                    Text(
                        text = stringResource(R.string.error_desc),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                    )
                    if (detail.isNotBlank()) {
                        Text(
                            text = detail,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.error,
                            textAlign = TextAlign.Center,
                        )
                    }
                    Button(
                        onClick = onRetry,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("error_retry_btn"),
                    ) {
                        Text(stringResource(R.string.retry_btn))
                    }
                    if (isRemote) {
                        OutlinedButton(
                            onClick = onSwitchOffline,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("error_switch_offline_btn"),
                        ) {
                            Text(stringResource(R.string.switch_to_offline_btn))
                        }
                    }
                    OutlinedButton(
                        onClick = onOpenSettings,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("error_open_settings_btn"),
                    ) {
                        Text(stringResource(R.string.sheet_title))
                    }
                }
            }
        }
    }
}
