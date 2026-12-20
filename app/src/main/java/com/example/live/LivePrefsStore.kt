package com.example.live

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * نگهداری رمزنگاری‌شده‌ی توکن نشست و آدرس سرور با AndroidKeyStore (AES-256-GCM)
 * بدون نیاز به وابستگی اضافی Gradle و مستثنی از پشتیبان‌گیری ابری اندروید.
 * کلید این بخش نیازمند اثر انگشت نیست تا سرویس پایش پس از راه‌اندازی مجدد گوشی هم فعال شود.
 */
object LivePrefsStore {
    private const val PREFS_NAME = "emperor_live_secure"
    private const val KEY_ALIAS = "emperor_live_monitor_key"
    private const val TRANSFORM = "AES/GCM/NoPadding"

    private const val KEY_TOKEN_IV = "tok_iv"
    private const val KEY_TOKEN_DATA = "tok_data"
    private const val KEY_URL_IV = "url_iv"
    private const val KEY_URL_DATA = "url_data"
    private const val KEY_MONITOR_ENABLED = "monitor_enabled"
    private const val KEY_PORTSIP_FALLBACK = "portsip_fallback_enabled"
    private const val KEY_LAST_ERROR = "last_error"
    private const val KEY_ACCOUNT_EMAIL = "account_email"
    private const val KEY_ACCOUNT_NAME = "account_name"
    private const val KEY_CRM_ENABLED = "crm_enabled"
    private const val KEY_NEEDS_RELOGIN = "needs_relogin"
    private const val KEY_SESSION_GEN = "session_gen"

    data class SessionSaveResult(
        val saved: Boolean,
        val accountChanged: Boolean,
        val sessionGen: Long,
    )

    @Volatile
    private var memBaseUrl: String? = null

    @Volatile
    private var memToken: String? = null

    @Volatile
    private var memAccountEmail: String? = null

    @Volatile
    private var memAccountName: String? = null

    @Volatile
    private var memCrmEnabled: Boolean? = null

    @Volatile
    private var memNeedsRelogin: Boolean? = null

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    @Synchronized
    fun saveCredentials(context: Context, baseUrl: String, token: String): Boolean {
        val existingEmail = getAccountEmail(context)
        val existingName = getAccountName(context)
        return saveSession(
            context = context,
            baseUrl = baseUrl,
            token = token,
            email = existingEmail,
            name = existingName,
            crmEnabled = true,
        ).saved
    }

    @Synchronized
    fun saveSession(
        context: Context,
        baseUrl: String,
        token: String,
        email: String,
        name: String,
        crmEnabled: Boolean,
    ): SessionSaveResult {
        val cleanUrl = LiveHelpers.normalizeBaseUrl(baseUrl)
        val cleanToken = token.trim()
        val cleanEmail = email.trim().lowercase()
        val cleanName = name.trim()
        if (!LiveHelpers.isValidBaseUrl(cleanUrl) || cleanToken.isEmpty()) {
            return SessionSaveResult(saved = false, accountChanged = false, sessionGen = getSessionGen(context))
        }

        val p = prefs(context)
        val prevCreds = getCredentials(context)
        val prevEmail = p.getString(KEY_ACCOUNT_EMAIL, "").orEmpty().trim().lowercase()
        val prevName = p.getString(KEY_ACCOUNT_NAME, "").orEmpty().trim()
        val prevCrm = p.getBoolean(KEY_CRM_ENABLED, false)
        val prevGen = p.getLong(KEY_SESSION_GEN, 0L)

        val accountChanged = (prevCreds?.second != cleanToken) ||
            (prevCreds?.first != cleanUrl) ||
            (prevEmail != cleanEmail) ||
            (prevName != cleanName) ||
            (prevCrm != crmEnabled)
        val nextGen = if (accountChanged) prevGen + 1L else prevGen

        return try {
            val encUrl = encrypt(cleanUrl)
            val encToken = encrypt(cleanToken)
            p.edit()
                .putString(KEY_URL_IV, encUrl.first)
                .putString(KEY_URL_DATA, encUrl.second)
                .putString(KEY_TOKEN_IV, encToken.first)
                .putString(KEY_TOKEN_DATA, encToken.second)
                .putString(KEY_ACCOUNT_EMAIL, cleanEmail)
                .putString(KEY_ACCOUNT_NAME, cleanName)
                .putBoolean(KEY_CRM_ENABLED, crmEnabled)
                .putBoolean(KEY_NEEDS_RELOGIN, false)
                .putLong(KEY_SESSION_GEN, nextGen)
                .putBoolean(KEY_MONITOR_ENABLED, crmEnabled)
                .putString(KEY_LAST_ERROR, "")
                .apply()
            memBaseUrl = cleanUrl
            memToken = cleanToken
            memAccountEmail = cleanEmail
            memAccountName = cleanName
            memCrmEnabled = crmEnabled
            memNeedsRelogin = false
            SessionSaveResult(saved = true, accountChanged = accountChanged, sessionGen = nextGen)
        } catch (_: Exception) {
            memBaseUrl = null
            memToken = null
            SessionSaveResult(saved = false, accountChanged = false, sessionGen = prevGen)
        }
    }

    @Synchronized
    fun getCredentials(context: Context): Pair<String, String>? {
        val cachedUrl = memBaseUrl
        val cachedToken = memToken
        if (!cachedUrl.isNullOrBlank() && !cachedToken.isNullOrBlank()) {
            return cachedUrl to cachedToken
        }
        val p = prefs(context)
        val urlIv = p.getString(KEY_URL_IV, null)
        val urlData = p.getString(KEY_URL_DATA, null)
        val tokIv = p.getString(KEY_TOKEN_IV, null)
        val tokData = p.getString(KEY_TOKEN_DATA, null)
        if (urlIv.isNullOrBlank() || urlData.isNullOrBlank() || tokIv.isNullOrBlank() || tokData.isNullOrBlank()) {
            return null
        }
        return try {
            val decUrl = decrypt(urlIv, urlData)
            val decToken = decrypt(tokIv, tokData)
            if (!LiveHelpers.isValidBaseUrl(decUrl) || decToken.isBlank()) {
                clearCredentials(context)
                null
            } else {
                memBaseUrl = decUrl
                memToken = decToken
                decUrl to decToken
            }
        } catch (_: Exception) {
            clearCredentials(context)
            null
        }
    }

    fun hasCredentials(context: Context): Boolean = getCredentials(context) != null

    @Synchronized
    fun clearCredentials(context: Context) {
        val p = prefs(context)
        val nextGen = p.getLong(KEY_SESSION_GEN, 0L) + 1L
        memBaseUrl = null
        memToken = null
        memAccountEmail = ""
        memAccountName = ""
        memCrmEnabled = false
        memNeedsRelogin = false
        p.edit()
            .remove(KEY_URL_IV)
            .remove(KEY_URL_DATA)
            .remove(KEY_TOKEN_IV)
            .remove(KEY_TOKEN_DATA)
            .remove(KEY_ACCOUNT_EMAIL)
            .remove(KEY_ACCOUNT_NAME)
            .putBoolean(KEY_CRM_ENABLED, false)
            .putBoolean(KEY_NEEDS_RELOGIN, false)
            .putLong(KEY_SESSION_GEN, nextGen)
            .putBoolean(KEY_MONITOR_ENABLED, false)
            .apply()
    }

    @Synchronized
    fun markNeedsRelogin(context: Context) {
        val p = prefs(context)
        val nextGen = p.getLong(KEY_SESSION_GEN, 0L) + 1L
        memBaseUrl = null
        memToken = null
        memNeedsRelogin = true
        p.edit()
            .remove(KEY_URL_IV)
            .remove(KEY_URL_DATA)
            .remove(KEY_TOKEN_IV)
            .remove(KEY_TOKEN_DATA)
            .putBoolean(KEY_NEEDS_RELOGIN, true)
            .putLong(KEY_SESSION_GEN, nextGen)
            .putBoolean(KEY_MONITOR_ENABLED, false)
            .apply()
    }

    fun getAccountEmail(context: Context): String {
        val cached = memAccountEmail
        if (cached != null) return cached
        return prefs(context).getString(KEY_ACCOUNT_EMAIL, "").orEmpty().also { memAccountEmail = it }
    }

    fun getAccountName(context: Context): String {
        val cached = memAccountName
        if (cached != null) return cached
        return prefs(context).getString(KEY_ACCOUNT_NAME, "").orEmpty().also { memAccountName = it }
    }

    fun getActiveAccountLabel(context: Context): String =
        getAccountName(context).trim().ifBlank { getAccountEmail(context).trim() }

    fun isCrmEnabled(context: Context): Boolean {
        val cached = memCrmEnabled
        if (cached != null) return cached
        return prefs(context).getBoolean(KEY_CRM_ENABLED, false).also { memCrmEnabled = it }
    }

    fun needsRelogin(context: Context): Boolean {
        val cached = memNeedsRelogin
        if (cached != null) return cached
        return prefs(context).getBoolean(KEY_NEEDS_RELOGIN, false).also { memNeedsRelogin = it }
    }

    fun getSessionGen(context: Context): Long =
        prefs(context).getLong(KEY_SESSION_GEN, 0L)

    fun isMonitorEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_MONITOR_ENABLED, false)

    fun setMonitorEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_MONITOR_ENABLED, enabled).apply()
    }

    fun isPortSipFallbackEnabled(context: Context): Boolean =
        prefs(context).getBoolean(KEY_PORTSIP_FALLBACK, false)

    fun setPortSipFallbackEnabled(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_PORTSIP_FALLBACK, enabled).apply()
    }

    fun getLastError(context: Context): String =
        prefs(context).getString(KEY_LAST_ERROR, "").orEmpty()

    fun setLastError(context: Context, message: String) {
        prefs(context).edit().putString(KEY_LAST_ERROR, message.take(160)).apply()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null)
        if (existing is SecretKey) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return gen.generateKey()
    }

    private fun encrypt(plainText: String): Pair<String, String> {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val enc = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        val ivB64 = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val dataB64 = Base64.encodeToString(enc, Base64.NO_WRAP)
        return ivB64 to dataB64
    }

    private fun decrypt(ivB64: String, dataB64: String): String {
        val iv = Base64.decode(ivB64, Base64.NO_WRAP)
        val data = Base64.decode(dataB64, Base64.NO_WRAP)
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return String(cipher.doFinal(data), Charsets.UTF_8)
    }
}
