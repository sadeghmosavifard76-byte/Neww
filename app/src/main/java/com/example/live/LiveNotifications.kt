package com.example.live

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import com.example.MainActivity
import com.example.R

/**
 * مدیریت کانال‌ها و اعلان‌های پایش تماس زنده، پیام‌های تیم (MessagingStyle) و حالت جایگزین heads-up.
 */
object LiveNotifications {
    const val CHANNEL_MONITOR = "live_monitor_status"
    const val CHANNEL_ALERTS = "live_call_alerts"
    const val CHANNEL_CHAT = "live_chat_messages"
    const val CHANNEL_CHAT_DM = "live_chat_dm"
    const val CHANNEL_UNREPORTED = "live_unreported_calls"

    const val NOTIF_ID_MONITOR = 4101
    const val NOTIF_ID_CALL = 4102
    const val NOTIF_ID_STATUS = 4103
    const val NOTIF_ID_CHAT_BASE = 4200
    const val NOTIF_ID_UNREPORTED = 4301

    const val EXTRA_OPEN_PROFILE_PHONE = "open_profile_phone"
    const val EXTRA_OPEN_REPORT_PHONE = "open_report_phone"
    const val EXTRA_OPEN_ACTION = "open_live_action"
    const val EXTRA_OPEN_CHAT_TARGET = "open_chat_target"
    const val EXTRA_CHAT_SCOPE = "extra_chat_scope"
    const val EXTRA_NOTIF_ID = "extra_notif_id"
    const val ACTION_OPEN_CHAT = "chat"
    const val ACTION_OPEN_UNREPORTED = "unreported"
    const val ACTION_MARK_CHAT_READ = "com.example.live.ACTION_MARK_CHAT_READ"

    private const val COLOR_GOLD = 0xFFD4AF37.toInt()
    private const val MAX_MESSAGES_PER_CONVO = 8

    private data class ChatEntry(
        val sender: String,
        val text: String,
        val timestampMs: Long,
    )

    private val chatHistoryLock = Any()
    private val chatHistory = HashMap<String, ArrayDeque<ChatEntry>>()

    @Volatile
    var isAppInForeground: Boolean = false

    @Volatile
    var activeChatScope: String = ""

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
            "پیام‌های تیم",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "نمایش فوری پیام‌های جدید گروه‌ها و کانال‌های تیم"
            enableVibration(true)
            setShowBadge(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        }

        val dmChannel = NotificationChannel(
            CHANNEL_CHAT_DM,
            "پیام‌های خصوصی تیم",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "نمایش فوری پیام‌های خصوصی (DM) همکاران با نشان طلایی"
            enableVibration(true)
            enableLights(true)
            lightColor = COLOR_GOLD
            setShowBadge(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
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
        nm.createNotificationChannel(dmChannel)
        nm.createNotificationChannel(unreportedChannel)
    }

    const val RELOGIN_MESSAGE = "برای ادامه‌ی اعلان‌ها یک‌بار وارد برنامه شوید"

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
        val needsSync = LivePrefsStore.needsRelogin(context) || !LivePrefsStore.hasCredentials(context)
        val accountLabel = LivePrefsStore.getActiveAccountLabel(context)
        val title = if (needsSync || accountLabel.isBlank()) {
            RELOGIN_MESSAGE
        } else {
            "فعال برای: $accountLabel"
        }
        val body = if (needsSync || accountLabel.isBlank()) {
            "تا همگام‌سازی حساب، اعلان پیام و تماس نمایش داده نمی‌شود"
        } else {
            "اعلان پیام و تماس فقط برای همین حساب فعال است"
        }
        return NotificationCompat.Builder(context, CHANNEL_MONITOR)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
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
        if (LivePrefsStore.needsRelogin(context) ||
            !LivePrefsStore.hasCredentials(context) ||
            !LivePrefsStore.isCrmEnabled(context)
        ) {
            return
        }
        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val localDigits = LiveHelpers.normalizePhoneDigits(LiveHelpers.toLocalPhone(phone))
        val hasCustomerName = lookup != null && lookup.found && lookup.name.isNotBlank()
        val titleName = if (hasCustomerName) {
            lookup!!.name
        } else if (isOutbound) {
            "تماس خروجی"
        } else {
            "تماس ورودی"
        }
        val formattedPhone = LiveHelpers.formatPhoneNotificationLtr(phone)
        val metaParts = mutableListOf<String>()
        if (lookup != null && !lookup.restricted && lookup.found) {
            metaParts.add(LiveHelpers.tierLabelFa(lookup.tier))
            if (lookup.orderCount > 0) {
                metaParts.add("${LiveHelpers.formatCountFa(lookup.orderCount)} سفارش")
            }
        }
        metaParts.add(stateLabel)
        val bodyText = if (metaParts.isNotEmpty()) {
            "$formattedPhone\n${metaParts.joinToString(" · ")}"
        } else {
            formattedPhone
        }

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
            .setContentText(formattedPhone)
            .setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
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

    fun showNeedsReloginNotification(context: Context) {
        showStatusError(context, RELOGIN_MESSAGE)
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

    private fun resolveChannelLabelFa(channelId: String): String = when (channelId.trim().lowercase()) {
        "ch_general" -> "گفتگوی عمومی"
        "ch_orders" -> "سفارش‌ها"
        "ch_support" -> "پشتیبانی و تماس"
        "ch_announce", "ch_announcements" -> "اعلان‌ها"
        else -> "گروه تیم"
    }

    fun showChatNotification(context: Context, chat: LiveChatEvent) {
        if (LivePrefsStore.needsRelogin(context) || !LivePrefsStore.hasCredentials(context)) return
        val activeName = LivePrefsStore.getAccountName(context)
        val activeEmail = LivePrefsStore.getAccountEmail(context)
        if (!LiveHelpers.shouldNotifyChat(chat, activeName, activeEmail)) return

        val isDm = chat.dmTo.isNotBlank()
        val sender = chat.from.ifBlank { "همکار" }
        val channelId = chat.channelId.ifBlank { "ch_general" }
        val scope = if (isDm) {
            "dm:${LiveHelpers.normalizeAccountName(sender)}"
        } else {
            "ch:$channelId"
        }
        // اگر برنامه در پیش‌زمینه و دقیقاً همین گفتگو باز باشد، اعلان سیستمی ساخته نشود
        if (isAppInForeground && activeChatScope.isNotBlank() && activeChatScope == scope) {
            return
        }

        ensureChannels(context)
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val groupLabel = if (isDm) "پیام خصوصی" else resolveChannelLabelFa(channelId)
        val title = "$sender · $groupLabel"
        val body = chat.preview.ifBlank { "یک پیام جدید ارسال شد" }
        val nowMs = System.currentTimeMillis()
        val entries = synchronized(chatHistoryLock) {
            val dq = chatHistory.getOrPut(scope) { ArrayDeque() }
            dq.addLast(ChatEntry(sender = sender, text = body, timestampMs = nowMs))
            while (dq.size > MAX_MESSAGES_PER_CONVO) {
                dq.removeFirst()
            }
            dq.toList()
        }

        val mePerson = Person.Builder()
            .setName(activeName.ifBlank { "من" })
            .build()
        val style = NotificationCompat.MessagingStyle(mePerson)
            .setGroupConversation(!isDm)
            .setConversationTitle(if (isDm) "$sender · پیام خصوصی" else groupLabel)
        for (item in entries) {
            val p = Person.Builder().setName(item.sender).build()
            style.addMessage(item.text, item.timestampMs, p)
        }

        val notifId = NOTIF_ID_CHAT_BASE + ((scope.hashCode() and 0x7fffffff) % 50)
        val targetExtra = if (isDm) "chat:dm:$sender" else "chat:ch:$channelId"
        val openPending = PendingIntent.getActivity(
            context,
            notifId,
            Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(EXTRA_OPEN_ACTION, ACTION_OPEN_CHAT)
                putExtra(EXTRA_OPEN_CHAT_TARGET, targetExtra)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val markReadPending = PendingIntent.getBroadcast(
            context,
            notifId + 1000,
            Intent(context, ChatAlertActionReceiver::class.java).apply {
                action = ACTION_MARK_CHAT_READ
                putExtra(EXTRA_CHAT_SCOPE, scope)
                putExtra(EXTRA_NOTIF_ID, notifId)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val channelToUse = if (isDm) CHANNEL_CHAT_DM else CHANNEL_CHAT
        val builder = NotificationCompat.Builder(context, channelToUse)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(style)
            .setNumber(entries.size)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openPending)
            .addAction(0, "بازکردن", openPending)
            .addAction(0, "علامت خوانده‌شد", markReadPending)
        if (isDm) {
            builder.setColor(COLOR_GOLD)
        }
        try {
            nm.notify(notifId, builder.build())
        } catch (_: SecurityException) {
            // مجوز اعلان در اندروید ۱۳+ هنوز اعطا نشده است
        }
    }

    fun markConversationRead(context: Context, scope: String, notifId: Int) {
        if (scope.isNotBlank()) {
            synchronized(chatHistoryLock) {
                chatHistory.remove(scope)
            }
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (notifId >= 0) {
            nm.cancel(notifId)
        }
    }

    fun showUnreportedSummaryNotification(context: Context, items: List<LiveUnreportedCall>) {
        if (items.isEmpty()) return
        if (LivePrefsStore.needsRelogin(context) ||
            !LivePrefsStore.hasCredentials(context) ||
            !LivePrefsStore.isCrmEnabled(context)
        ) {
            return
        }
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
            body = "$dirLabel · ${LiveHelpers.formatPhoneNotificationLtr(single.displayPhone)} — برای ثبت گزارش بزنید"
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

    /** پاک‌سازی اعلان‌های حساب قبلی هنگام تعویض حساب یا خروج از برنامه. */
    fun cancelUserAlerts(context: Context) {
        synchronized(chatHistoryLock) {
            chatHistory.clear()
        }
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        nm.cancel(NOTIF_ID_CALL)
        nm.cancel(NOTIF_ID_UNREPORTED)
        nm.cancel(NOTIF_ID_STATUS)
        for (i in 0 until 50) {
            nm.cancel(NOTIF_ID_CHAT_BASE + i)
        }
    }
}
