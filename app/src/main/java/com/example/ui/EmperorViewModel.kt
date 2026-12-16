package com.example.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.ConnectionMode
import com.example.data.HealthCheckResult
import com.example.data.ServerConfig
import com.example.data.ServerConfigStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class EmperorUiState(
    val config: ServerConfig = ServerConfig(),
    val isLoading: Boolean = true,
    val progress: Int = 0,
    val canGoBack: Boolean = false,
    val hasError: Boolean = false,
    val errorDetail: String = "",
    val showServerSheet: Boolean = false,
    val healthResult: HealthCheckResult = HealthCheckResult.Idle,
    val reloadSignal: Int = 0,
    val homeSignal: Int = 0,
    val topEdgeColorHex: String = "#500719",
)

class EmperorViewModel(application: Application) : AndroidViewModel(application) {
    private val configStore = ServerConfigStore(application.applicationContext)

    private val _uiState = MutableStateFlow(EmperorUiState())
    val uiState: StateFlow<EmperorUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            configStore.configFlow.collect { saved ->
                _uiState.update { cur ->
                    cur.copy(config = saved, hasError = false)
                }
            }
        }
    }

    fun openServerSheet() {
        _uiState.update { it.copy(showServerSheet = true, healthResult = HealthCheckResult.Idle) }
    }

    fun dismissServerSheet() {
        _uiState.update { it.copy(showServerSheet = false) }
    }

    fun setTopEdgeColor(hexColor: String) {
        val clean = hexColor.trim()
        if (Regex("^#[0-9a-fA-F]{6}$").matches(clean)) {
            _uiState.update { it.copy(topEdgeColorHex = clean) }
        }
    }

    fun testServer(url: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(healthResult = HealthCheckResult.Testing) }
            val result = configStore.testServerHealth(url)
            _uiState.update { it.copy(healthResult = result) }
        }
    }

    fun saveServerConfig(mode: ConnectionMode, url: String) {
        viewModelScope.launch {
            configStore.save(mode, url)
            _uiState.update {
                it.copy(
                    showServerSheet = false,
                    hasError = false,
                    isLoading = true,
                    homeSignal = it.homeSignal + 1,
                )
            }
        }
    }

    fun switchToOfflineMode() {
        viewModelScope.launch {
            val currentUrl = _uiState.value.config.serverUrl
            configStore.save(ConnectionMode.LOCAL_BUNDLED, currentUrl)
            _uiState.update {
                it.copy(
                    hasError = false,
                    isLoading = true,
                    homeSignal = it.homeSignal + 1,
                )
            }
        }
    }

    fun triggerReload() {
        _uiState.update { it.copy(hasError = false, isLoading = true, reloadSignal = it.reloadSignal + 1) }
    }

    fun triggerHome() {
        _uiState.update { it.copy(hasError = false, isLoading = true, homeSignal = it.homeSignal + 1) }
    }

    fun onPageStarted() {
        _uiState.update { it.copy(isLoading = true, hasError = false) }
    }

    fun onPageFinished(canGoBack: Boolean) {
        _uiState.update { it.copy(isLoading = false, progress = 100, canGoBack = canGoBack) }
    }

    fun onProgressChanged(progress: Int) {
        _uiState.update { it.copy(progress = progress, isLoading = progress < 100) }
    }

    fun onPageError(detail: String) {
        _uiState.update { it.copy(isLoading = false, hasError = true, errorDetail = detail) }
    }
}
