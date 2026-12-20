package com.example.live

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * پس از روشن شدن گوشی، فقط در صورتی که کاربر قبلاً «پایش تماس» را فعال کرده باشد، سرویس را اجرا می‌کند.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
        if (LivePrefsStore.isMonitorEnabled(context) &&
            LivePrefsStore.isCrmEnabled(context) &&
            !LivePrefsStore.needsRelogin(context) &&
            LivePrefsStore.hasCredentials(context)
        ) {
            CallMonitorService.start(context)
        }
    }
}
