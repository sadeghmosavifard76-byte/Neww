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
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.R
import com.example.data.ConnectionMode
import com.example.ui.theme.BurgundyDeep
import com.example.ui.theme.MatteGold
import com.example.ui.theme.WarmWhite
import com.example.ui.theme.WineRed

@Composable
fun EmperorLeatherApp(
    sharedText: String? = null,
    onSharedTextConsumed: () -> Unit = {},
    viewModel: EmperorViewModel = viewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    var webView by remember { mutableStateOf<WebView?>(null) }

    BackHandler(enabled = state.canGoBack) {
        webView?.goBack()
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            EmperorTopBar(
                mode = state.config.mode,
                canGoBack = state.canGoBack,
                isLoading = state.isLoading,
                progress = state.progress,
                onBack = { webView?.goBack() },
                onReload = { viewModel.triggerReload() },
                onOpenServerSettings = { viewModel.openServerSheet() },
            )
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
        ) {
            EmperorWebView(
                targetUrl = state.config.activeUrl,
                reloadSignal = state.reloadSignal,
                homeSignal = state.homeSignal,
                sharedText = sharedText,
                onSharedTextConsumed = onSharedTextConsumed,
                onWebViewReady = { webView = it },
                onPageStarted = { viewModel.onPageStarted() },
                onPageFinished = { viewModel.onPageFinished(it) },
                onProgressChanged = { viewModel.onProgressChanged(it) },
                onPageError = { viewModel.onPageError(it) },
                modifier = Modifier.fillMaxSize(),
            )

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

@Composable
private fun EmperorTopBar(
    mode: ConnectionMode,
    canGoBack: Boolean,
    isLoading: Boolean,
    progress: Int,
    onBack: () -> Unit,
    onReload: () -> Unit,
    onOpenServerSettings: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(
                Brush.horizontalGradient(
                    colors = listOf(BurgundyDeep, WineRed),
                ),
            )
            .statusBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (canGoBack) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.testTag("webview_back_btn"),
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                        contentDescription = stringResource(R.string.back_btn_cd),
                        tint = WarmWhite,
                    )
                }
            }

            Image(
                painter = painterResource(id = R.drawable.emperor_leather_icon_1796383788859),
                contentDescription = stringResource(R.string.app_name),
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .size(38.dp)
                    .clip(CircleShape)
                    .border(BorderStroke(1.2.dp, MatteGold.copy(alpha = 0.75f)), CircleShape),
            )

            Spacer(Modifier.width(10.dp))

            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = stringResource(R.string.app_name),
                    style = MaterialTheme.typography.titleSmall,
                    color = WarmWhite,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = if (mode == ConnectionMode.REMOTE_SERVER) {
                        stringResource(R.string.mode_server_label)
                    } else {
                        stringResource(R.string.mode_offline_label)
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = MatteGold,
                    maxLines = 1,
                )
            }

            IconButton(
                onClick = onReload,
                modifier = Modifier.testTag("reload_btn"),
            ) {
                Icon(
                    imageVector = Icons.Filled.Refresh,
                    contentDescription = stringResource(R.string.reload_btn_cd),
                    tint = WarmWhite,
                )
            }

            Button(
                onClick = onOpenServerSettings,
                colors = ButtonDefaults.buttonColors(
                    containerColor = MatteGold,
                    contentColor = BurgundyDeep,
                ),
                shape = RoundedCornerShape(14.dp),
                contentPadding = PaddingValues(horizontal = 13.dp, vertical = 6.dp),
                modifier = Modifier
                    .height(40.dp)
                    .testTag("open_server_settings_btn"),
            ) {
                Icon(
                    imageVector = Icons.Filled.Dns,
                    contentDescription = null,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(5.dp))
                Text(
                    text = stringResource(R.string.server_settings_btn),
                    style = MaterialTheme.typography.labelMedium,
                )
            }
        }

        if (isLoading && progress in 1..99) {
            LinearProgressIndicator(
                progress = { progress / 100f },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp),
                color = MatteGold,
                trackColor = Color.Transparent,
            )
        } else {
            HorizontalDivider(
                thickness = 1.dp,
                color = MatteGold.copy(alpha = 0.28f),
            )
        }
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
                    Icon(
                        imageVector = Icons.Filled.CloudOff,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(48.dp),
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
