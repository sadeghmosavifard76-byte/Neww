package com.example.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.CloudDone
import androidx.compose.material.icons.filled.Dns
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.PhoneAndroid
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.data.ConnectionMode
import com.example.data.HealthCheckResult
import com.example.data.ServerConfig
import com.example.ui.theme.StatusErr
import com.example.ui.theme.StatusErrBg
import com.example.ui.theme.StatusOk
import com.example.ui.theme.StatusOkBg

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ServerSettingsSheet(
    currentConfig: ServerConfig,
    healthResult: HealthCheckResult,
    onDismiss: () -> Unit,
    onTestConnection: (String) -> Unit,
    onSave: (ConnectionMode, String) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var selectedMode by remember(currentConfig) { mutableStateOf(currentConfig.mode) }
    var urlInput by remember(currentConfig) { mutableStateOf(currentConfig.serverUrl) }
    var localValidationError by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    imageVector = Icons.Filled.Dns,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.sheet_title),
                    style = MaterialTheme.typography.titleMedium,
                )
            }

            Text(
                text = stringResource(R.string.sheet_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )

            ModeChoiceCard(
                selected = selectedMode == ConnectionMode.LOCAL_BUNDLED,
                title = stringResource(R.string.mode_local_title),
                subtitle = stringResource(R.string.mode_local_desc),
                icon = Icons.Filled.PhoneAndroid,
                testTag = "mode_local_option",
                onClick = {
                    selectedMode = ConnectionMode.LOCAL_BUNDLED
                    localValidationError = null
                },
            )

            ModeChoiceCard(
                selected = selectedMode == ConnectionMode.REMOTE_SERVER,
                title = stringResource(R.string.mode_remote_title),
                subtitle = stringResource(R.string.mode_remote_desc),
                icon = Icons.Filled.CloudDone,
                testTag = "mode_remote_option",
                onClick = { selectedMode = ConnectionMode.REMOTE_SERVER },
            )

            if (selectedMode == ConnectionMode.REMOTE_SERVER) {
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    OutlinedTextField(
                        value = urlInput,
                        onValueChange = {
                            urlInput = it
                            localValidationError = null
                        },
                        label = { Text(stringResource(R.string.server_url_label)) },
                        placeholder = { Text(stringResource(R.string.server_url_hint)) },
                        singleLine = true,
                        isError = localValidationError != null,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("server_url_input"),
                    )
                }

                if (localValidationError != null) {
                    Text(
                        text = localValidationError.orEmpty(),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TextButton(
                        onClick = {
                            urlInput = ServerConfig.DEFAULT_GITHUB_PAGES_URL
                            localValidationError = null
                        },
                        modifier = Modifier.testTag("fill_github_pages_btn"),
                    ) {
                        Text(stringResource(R.string.quick_github_pages_btn))
                    }

                    OutlinedButton(
                        onClick = {
                            if (!ServerConfig.isValidHttpUrl(urlInput)) {
                                localValidationError = "آدرس باید با http:// یا https:// شروع شود"
                            } else {
                                onTestConnection(urlInput)
                            }
                        },
                        modifier = Modifier.testTag("test_connection_btn"),
                    ) {
                        if (healthResult is HealthCheckResult.Testing) {
                            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                            Spacer(Modifier.width(6.dp))
                            Text(stringResource(R.string.testing_connection))
                        } else {
                            Text(stringResource(R.string.test_connection_btn))
                        }
                    }
                }

                when (healthResult) {
                    is HealthCheckResult.Success -> StatusBanner(
                        ok = true,
                        message = healthResult.detail,
                    )
                    is HealthCheckResult.Failure -> StatusBanner(
                        ok = false,
                        message = healthResult.detail,
                    )
                    else -> Unit
                }
            }

            Spacer(Modifier.height(4.dp))

            Button(
                onClick = {
                    if (selectedMode == ConnectionMode.REMOTE_SERVER && !ServerConfig.isValidHttpUrl(urlInput)) {
                        localValidationError = "آدرس باید با http:// یا https:// شروع شود"
                        return@Button
                    }
                    onSave(selectedMode, urlInput)
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp)
                    .testTag("save_server_config_btn"),
            ) {
                Text(stringResource(R.string.save_and_apply_btn))
            }

            Spacer(Modifier.height(12.dp))
        }
    }
}

@Composable
private fun ModeChoiceCard(
    selected: Boolean,
    title: String,
    subtitle: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    testTag: String,
    onClick: () -> Unit,
) {
    Surface(
        shape = MaterialTheme.shapes.medium,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
        else MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
        border = BorderStroke(
            width = if (selected) 1.5.dp else 1.dp,
            color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .testTag(testTag)
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = selected, onClick = onClick)
            Spacer(Modifier.width(6.dp))
            Icon(
                imageVector = icon,
                contentDescription = null,
                tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(text = title, style = MaterialTheme.typography.titleSmall)
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun StatusBanner(ok: Boolean, message: String) {
    Surface(
        shape = MaterialTheme.shapes.small,
        color = if (ok) StatusOkBg else StatusErrBg,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            modifier = Modifier.padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(
                imageVector = if (ok) Icons.Filled.CheckCircle else Icons.Filled.ErrorOutline,
                contentDescription = null,
                tint = if (ok) StatusOk else StatusErr,
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = if (ok) StatusOk else StatusErr,
            )
        }
    }
}
