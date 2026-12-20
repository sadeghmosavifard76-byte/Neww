package com.example.live

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * حالت پشتیبان اختیاری (پیش‌فرض خاموش) برای خواندن اعلان تماس ورودی از PortSIP.
 * هیچ متن اعلانی در حافظه ماندگار، فایل یا لاگ ذخیره نمی‌شود؛ فقط شماره تلفن موقتاً استخراج می‌شود.
 */
class PortSipNotificationListener : NotificationListenerService() {
    @Volatile
    private var lastPhone: String = ""

    @Volatile
    private var lastAtMs: Long = 0L

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (!LivePrefsStore.isPortSipFallbackEnabled(this)) return
        if (!LivePrefsStore.isMonitorEnabled(this) ||
            !LivePrefsStore.isCrmEnabled(this) ||
            LivePrefsStore.needsRelogin(this) ||
            !LivePrefsStore.hasCredentials(this)
        ) return

        val pkg = sbn.packageName?.lowercase().orEmpty()
        if (!pkg.contains("portsip")) return

        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()

        val extractedPhone = LiveHelpers.extractPhoneFromText(title)
            ?: LiveHelpers.extractPhoneFromText(text)
            ?: LiveHelpers.extractPhoneFromText(bigText)
            ?: return

        val now = System.currentTimeMillis()
        if (extractedPhone == lastPhone && now - lastAtMs < DEDUPE_WINDOW_MS) return
        lastPhone = extractedPhone
        lastAtMs = now

        CallMonitorService.showPortSipIncoming(this, extractedPhone)
    }

    private companion object {
        const val DEDUPE_WINDOW_MS = 10_000L
    }
}
