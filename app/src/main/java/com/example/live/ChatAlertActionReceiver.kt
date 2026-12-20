package com.example.live

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * دریافت‌کننده دکمه‌ی «علامت خوانده‌شد» روی اعلان‌های پیام تیمی.
 * اعلان و بافر تاریخچه‌ی همان گفتگو را بدون باز کردن برنامه پاک می‌کند.
 */
class ChatAlertActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != LiveNotifications.ACTION_MARK_CHAT_READ) return
        val scope = intent.getStringExtra(LiveNotifications.EXTRA_CHAT_SCOPE).orEmpty()
        val notifId = intent.getIntExtra(LiveNotifications.EXTRA_NOTIF_ID, -1)
        LiveNotifications.markConversationRead(context, scope, notifId)
    }
}
