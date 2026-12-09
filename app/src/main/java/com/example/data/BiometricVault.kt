package com.example.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * نگهداری امن ایمیل و رمز با کلید Keystore که فقط با اثر انگشت باز می‌شود.
 */
class BiometricVault(private val activity: FragmentActivity) {
    private val prefs = activity.getSharedPreferences("emperor_bio", Context.MODE_PRIVATE)

    fun isAvailable(): Boolean =
        BiometricManager.from(activity)
            .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS

    fun isEnabled(): Boolean = prefs.contains(KEY_DATA) && keyExists()

    fun disable() {
        prefs.edit().clear().apply()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(ALIAS)
        } catch (_: Exception) {
        }
    }

    fun enroll(email: String, password: String, onDone: (Boolean) -> Unit) {
        try {
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.ENCRYPT_MODE, createKey())
            prompt(cipher, "فعال‌سازی ورود با اثر انگشت", { c ->
                val plain = "$email\n$password".toByteArray(Charsets.UTF_8)
                val enc = c.doFinal(plain)
                prefs.edit()
                    .putString(KEY_IV, Base64.encodeToString(c.iv, Base64.NO_WRAP))
                    .putString(KEY_DATA, Base64.encodeToString(enc, Base64.NO_WRAP))
                    .apply()
                onDone(true)
            }, { onDone(false) })
        } catch (_: Exception) {
            disable()
            onDone(false)
        }
    }

    fun unlock(onResult: (String?, String?) -> Unit) {
        try {
            val iv = Base64.decode(prefs.getString(KEY_IV, "") ?: "", Base64.NO_WRAP)
            val data = Base64.decode(prefs.getString(KEY_DATA, "") ?: "", Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, getKey(), GCMParameterSpec(128, iv))
            prompt(cipher, "ورود با اثر انگشت", { c ->
                val parts = String(c.doFinal(data), Charsets.UTF_8).split("\n", limit = 2)
                if (parts.size == 2) onResult(parts[0], parts[1]) else onResult(null, null)
            }, { onResult(null, null) })
        } catch (_: Exception) {
            // کلید با تغییر اثر انگشت‌ها باطل می‌شود؛ باید دوباره با رمز وارد شد.
            disable()
            onResult(null, null)
        }
    }

    private fun prompt(cipher: Cipher, title: String, ok: (Cipher) -> Unit, fail: () -> Unit) {
        val executor = ContextCompat.getMainExecutor(activity)
        val bp = BiometricPrompt(activity, executor, object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                val c = result.cryptoObject?.cipher
                if (c == null) {
                    fail()
                    return
                }
                try {
                    ok(c)
                } catch (_: Exception) {
                    fail()
                }
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = fail()
        })
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setNegativeButtonText("انصراف")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .build()
        bp.authenticate(info, BiometricPrompt.CryptoObject(cipher))
    }

    private fun keyExists(): Boolean = try {
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.containsAlias(ALIAS)
    } catch (_: Exception) {
        false
    }

    private fun getKey(): SecretKey =
        (KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            .getKey(ALIAS, null) as SecretKey)

    private fun createKey(): SecretKey {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setUserAuthenticationRequired(true)
                .setInvalidatedByBiometricEnrollment(true)
                .build(),
        )
        return gen.generateKey()
    }

    private companion object {
        const val ALIAS = "emperor_bio_key"
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val KEY_IV = "iv"
        const val KEY_DATA = "data"
    }
}
