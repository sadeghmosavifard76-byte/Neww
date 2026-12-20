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
    private val pendingLiveAction = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        extractNotificationTarget(intent)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        setContent {
            EmperorLeatherTheme {
                EmperorLeatherApp(
                    pendingProfilePhone = pendingProfilePhone.value,
                    onConsumeProfilePhone = { pendingProfilePhone.value = null },
                    pendingLiveAction = pendingLiveAction.value,
                    onConsumeLiveAction = { pendingLiveAction.value = null },
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        LiveNotifications.isAppInForeground = true
    }

    override fun onPause() {
        LiveNotifications.isAppInForeground = false
        super.onPause()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        extractNotificationTarget(intent)
    }

    private fun extractNotificationTarget(intent: Intent?) {
        val chatTarget = intent?.getStringExtra(LiveNotifications.EXTRA_OPEN_CHAT_TARGET).orEmpty()
        if (chatTarget.startsWith("chat:dm:") || chatTarget.startsWith("chat:ch:")) {
            pendingLiveAction.value = chatTarget
            intent?.removeExtra(LiveNotifications.EXTRA_OPEN_CHAT_TARGET)
            intent?.removeExtra(LiveNotifications.EXTRA_OPEN_ACTION)
        } else {
            val rawAction = intent?.getStringExtra(LiveNotifications.EXTRA_OPEN_ACTION)
            if (rawAction == LiveNotifications.ACTION_OPEN_CHAT || rawAction == LiveNotifications.ACTION_OPEN_UNREPORTED) {
                pendingLiveAction.value = rawAction
                intent.removeExtra(LiveNotifications.EXTRA_OPEN_ACTION)
            }
        }
        val raw = intent?.getStringExtra(LiveNotifications.EXTRA_OPEN_PROFILE_PHONE) ?: return
        val digits = LiveHelpers.normalizePhoneDigits(LiveHelpers.toLocalPhone(raw))
        if (digits.length >= 10) {
            pendingProfilePhone.value = digits
            intent.removeExtra(LiveNotifications.EXTRA_OPEN_PROFILE_PHONE)
        }
    }
}
