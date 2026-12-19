package com.example

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import androidx.fragment.app.FragmentActivity
import com.example.live.LiveHelpers
import com.example.live.LiveNotifications
import com.example.ui.EmperorLeatherApp
import com.example.ui.theme.EmperorLeatherTheme

class MainActivity : FragmentActivity() {
    private val pendingProfilePhone = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        extractProfilePhone(intent)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        setContent {
            EmperorLeatherTheme {
                EmperorLeatherApp(
                    pendingProfilePhone = pendingProfilePhone.value,
                    onConsumeProfilePhone = { pendingProfilePhone.value = null },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractProfilePhone(intent)
    }

    private fun extractProfilePhone(intent: Intent?) {
        val raw = intent?.getStringExtra(LiveNotifications.EXTRA_OPEN_PROFILE_PHONE) ?: return
        val digits = LiveHelpers.normalizePhoneDigits(LiveHelpers.toLocalPhone(raw))
        if (digits.length >= 10) {
            pendingProfilePhone.value = digits
            intent.removeExtra(LiveNotifications.EXTRA_OPEN_PROFILE_PHONE)
        }
    }
}
