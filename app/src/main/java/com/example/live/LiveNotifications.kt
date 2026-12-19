package com.example.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import com.example.MainActivity
import com.example.R

/**
 * مدیریت کانال‌ها و اعلان‌های پایش تماس زنده و حالت جایگزین heads-up (وقتی مجوز overlay وجود ندارد).
 */
object LiveNotifications {
    const val CHANNEL_MONITOR = "live_monitor_status"
    const val CHANNEL_ALERTS = "live_call_alerts"
    const val CHANNEL_CHAT = "live_chat_messages"
    const val CHANNEL_UNREPORTED = "live_unreported_calls"

    const val NOTIF_ID_MONITOR = 4101
    const val NOTIF_ID_CALL = 4102
    const val NOTIF_ID_STATUS = 4103
    const val NOTIF_ID_CHAT_BASE = 4200
    const val NOTIF_ID_UNREPORTED = 4301

    const val EXTRA_OPEN_PROFILE_PHONE = "open_profile_phone"
    const val EXTRA_OPEN_REPORT_PHONE = "open_report_phone"
    const val EXTRA_OPEN_ACTION = "open_live_action"
    const val ACTION_OPEN_CHAT = "chat"
    const val ACTION_OPEN_UNREPORTED = "unreported"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val monitorChannel = NotificationChannel(
            CHANNEL_MONITOR,
            "پایش تماس زنده",
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = "اعلان کم‌اهمیت برای فعال ماندن پایش تماس‌های ورودی فروشگاه"
            setShowBadge(false)
            enableLights(false)
            enableVibration(false)
        }

        val alertsChannel = NotificationChannel(
            CHANNEL_ALERTS,
            "هشدار تماس ورودی",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "نمایش فوری تماس ورودی و خطاهای دسترسی پایش تماس"
            enableVibration(true)
        }

        val chatChannel = NotificationChannel(
            CHANNEL_CHAT,
            "پیام‌های چت تیمی",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "نمایش فوری پیام‌های جدید تیم و پیام‌های خصوصی"
            enableVibration(true)
        }

        val unreportedChannel = NotificationChannel(
            CHANNEL_UNREPORTED,
            "یادآور گزارش تماس",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "یادآوری تماس‌های پایان‌یافته‌ای که هنوز گزارش آن‌ها ثبت نشده است"
        }

        nm.createNotificationChannel(monitorChannel)
        nm.createNotificationChannel(alertsChannel)
        nm.createNotificationChannel(chatChannel)
        nm.createNotificationChannel(unreportedChannel)
    }

    fun buildMonitorNotification(context: Context): Notification {
        ensureChannels(context)
        val openApp = PendingIntent.getActivity(
            context,
            100,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(context, CHANNEL_MONITOR)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("پایش تماس فعال است")
            .setContentText("تماس‌های ورودی فروشگاه در حال بررسی هستند")
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(openApp)
            .build()
    }

    /** اعلان heads-up جایگزین وقتی کاربر مجوز نمایش روی برنامه‌های دیگر را نداده باشد. */
    fun showCallHeadsUp(
        context: Context,
        phone: String,
        lookup: LiveLookupResult?,
        stateLabel: String,
        isOutbound: Boolean = false,
    ) {
        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val localDigits = LiveHelpers.normalizePhoneDigits(LiveHelpers.toLocalPhone(phone))
        val titleName = lookup?.name?.takeIf { it.isNotBlank() } ?: if (isOutbound) "تماس خروجی" else "تماس ورودی"
        val formattedPhone = LiveHelpers.formatPhoneFa(phone)
        val summaryParts = mutableListOf(formattedPhone)
        if (lookup != null && !lookup.restricted && lookup.found) {
            summaryParts.add(LiveHelpers.tierLabelFa(lookup.tier))
            if (lookup.orderCount > 0) {
                summaryParts.add("${LiveHelpers.formatCountFa(lookup.orderCount)} سفارش")
            }
        }
        summaryParts.add(stateLabel)

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (localDigits.isNotEmpty()) {
                putExtra(EXTRA_OPEN_PROFILE_PHONE, localDigits)
            }
        }
        val contentPending = PendingIntent.getActivity(
            context,
            201,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val reportPending = PendingIntent.getActivity(
            context,
            202,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if (localDigits.isNotEmpty()) {
                    putExtra(EXTRA_OPEN_PROFILE_PHONE, localDigits)
                    putExtra(EXTRA_OPEN_REPORT_PHONE, localDigits)
                }
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notif = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(titleName)
            .setContentText(summaryParts.joinToString(" · "))
            .setStyle(NotificationCompat.BigTextStyle().bigText(summaryParts.joinToString(" · ")))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setAutoCancel(true)
            .setContentIntent(contentPending)
            .addAction(0, "ثبت گزارش", reportPending)
            .build()

        try {
            nm.notify(NOTIF_ID_CALL, notif)
        } catch (_: SecurityException) {
            // مجوز اعلان در اندروید ۱۳+ هنوز اعطا نشده است
        }
    }

    fun showStatusError(context: Context, message: String) {
        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val openPending = PendingIntent.getActivity(
            context,
            301,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notif = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("پایش تماس زنده متوقف شد")
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build()
        try {
            nm.notify(NOTIF_ID_STATUS, notif)
        } catch (_: SecurityException) {
            // مجوز اعلان در دسترس نیست
        }
    }

    fun showChatNotification(context: Context, chat: LiveChatEvent) {
        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val sender = chat.from.ifBlank { "همکار" }
        val title = if (chat.dmTo.isNotBlank()) "پیام خصوصی از $sender" else "پیام جدید از $sender"
        val body = chat.preview.ifBlank { "یک پیام جدید ارسال شد" }
        val notifId = NOTIF_ID_CHAT_BASE + ((chat.id.hashCode() and 0x7fffffff) % 50)
        val openPending = PendingIntent.getActivity(
            context,
            notifId,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_OPEN_ACTION, ACTION_OPEN_CHAT)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notif = NotificationCompat.Builder(context, CHANNEL_CHAT)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build()
        try {
            nm.notify(notifId, notif)
        } catch (_: SecurityException) {
            // مجوز اعلان در اندروید ۱۳+ هنوز اعطا نشده است
        }
    }

    fun showUnreportedSummaryNotification(context: Context, items: List<LiveUnreportedCall>) {
        if (items.isEmpty()) return
        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val single = items.singleOrNull()
        val title: String
        val body: String
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        if (single != null) {
            val dirLabel = if (single.isOutbound) "تماس خروجی" else "تماس ورودی"
            title = "گزارش تماس ثبت نشده"
            body = "$dirLabel · ${LiveHelpers.formatPhoneFa(single.displayPhone)} — برای ثبت گزارش بزنید"
            val digits = LiveHelpers.normalizePhoneDigits(single.localPhone)
            if (digits.length >= 10) {
                openIntent.putExtra(EXTRA_OPEN_PROFILE_PHONE, digits)
            } else {
                openIntent.putExtra(EXTRA_OPEN_ACTION, ACTION_OPEN_UNREPORTED)
            }
        } else {
            title = "${LiveHelpers.formatCountFa(items.size)} تماس بدون گزارش"
            body = "لطفاً گزارش تماس‌های اخیر را ثبت کنید"
            openIntent.putExtra(EXTRA_OPEN_ACTION, ACTION_OPEN_UNREPORTED)
        }
        val openPending = PendingIntent.getActivity(
            context,
            401,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notif = NotificationCompat.Builder(context, CHANNEL_UNREPORTED)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .build()
        try {
            nm.notify(NOTIF_ID_UNREPORTED, notif)
        } catch (_: SecurityException) {
            // مجوز اعلان در دسترس نیست
        }
    }

    fun cancelCallAlert(context: Context) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.cancel(NOTIF_ID_CALL)
    }
}
