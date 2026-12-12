package com.example.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

private val Context.emperorDataStore by preferencesDataStore(name = "emperor_leather_prefs")

enum class ConnectionMode(val id: String) {
    LOCAL_BUNDLED("local"),
    REMOTE_SERVER("remote");

    companion object {
        fun fromId(id: String?): ConnectionMode =
            entries.firstOrNull { it.id == id } ?: LOCAL_BUNDLED
    }
}

data class ServerConfig(
    val mode: ConnectionMode = ConnectionMode.LOCAL_BUNDLED,
    val serverUrl: String = DEFAULT_WEBLINES_URL,
) {
    val activeUrl: String
        get() = if (mode == ConnectionMode.REMOTE_SERVER && isValidHttpUrl(serverUrl)) {
            normalizeUrl(serverUrl)
        } else {
            LOCAL_ASSET_URL
        }

    companion object {
        const val LOCAL_ASSET_URL = "https://appassets.androidplatform.net/assets/web/index.html"
        const val DEFAULT_WEBLINES_URL = "https://emperor-leather.weblines.ir"
        const val DEFAULT_GITHUB_PAGES_URL = "https://sadeghmosavifard76-byte.github.io/neww/"

        fun normalizeUrl(raw: String): String {
            val trimmed = raw.trim().trimEnd('/')
            return if (trimmed.isEmpty()) "" else trimmed
        }

        fun isValidHttpUrl(raw: String): Boolean {
            val s = raw.trim()
            return (s.startsWith("https://") || s.startsWith("http://")) && s.length > 10
        }
    }
}

sealed interface HealthCheckResult {
    data object Idle : HealthCheckResult
    data object Testing : HealthCheckResult
    data class Success(val detail: String) : HealthCheckResult
    data class Failure(val detail: String) : HealthCheckResult
}

class ServerConfigStore(private val context: Context) {
    private val keyMode = stringPreferencesKey("connection_mode")
    private val keyUrl = stringPreferencesKey("server_url")

    val configFlow: Flow<ServerConfig> = context.emperorDataStore.data.map { prefs ->
        ServerConfig(
            mode = ConnectionMode.fromId(prefs[keyMode]),
            serverUrl = prefs[keyUrl] ?: ServerConfig.DEFAULT_WEBLINES_URL,
        )
    }

    suspend fun save(mode: ConnectionMode, serverUrl: String) {
        context.emperorDataStore.edit { prefs ->
            prefs[keyMode] = mode.id
            prefs[keyUrl] = ServerConfig.normalizeUrl(serverUrl)
        }
    }

    suspend fun testServerHealth(rawUrl: String): HealthCheckResult = withContext(Dispatchers.IO) {
        val base = ServerConfig.normalizeUrl(rawUrl)
        if (!ServerConfig.isValidHttpUrl(base)) {
            return@withContext HealthCheckResult.Failure("آدرس باید با http:// یا https:// شروع شود.")
        }

        // First probe Docker REST API /api/v1/health
        val apiHealth = probeUrl("$base/api/v1/health")
        if (apiHealth) {
            return@withContext HealthCheckResult.Success("سرور داکر امپراطور چرم متصل و آماده همگام‌سازی است")
        }

        // Fallback: probe static website root (e.g., GitHub Pages or static hosting)
        val siteOk = probeUrl("$base/")
        if (siteOk) {
            return@withContext HealthCheckResult.Success("وب‌سایت امپراطور چرم در دسترس است")
        }

        HealthCheckResult.Failure("پاسخی از سرور دریافت نشد؛ آدرس و روشن بودن سرویس را بررسی کنید.")
    }

    private fun probeUrl(target: String): Boolean {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(target).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 6000
                readTimeout = 6000
                instanceFollowRedirects = true
                // برخی سرورها درخواست با User-Agent پیش‌فرض اندروید را رد می‌کنند
                setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36")
                setRequestProperty("Accept", "application/json,text/html,*/*")
            }
            val code = conn.responseCode
            // هر پاسخ HTTP (حتی ۴۰۳) یعنی سرور در دسترس است؛ فقط خطای سرور (۵xx) و قطعی شبکه شکست است
            code in 200..499
        } catch (_: Exception) {
            false
        } finally {
            conn?.disconnect()
        }
    }
}
