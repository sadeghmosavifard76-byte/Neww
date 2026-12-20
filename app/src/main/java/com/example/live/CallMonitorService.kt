package com.example.live

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * سرویس پیش‌زمینه پایش تماس‌های ورودی فروشگاه (specialUse).
 * تماس‌های ورودی و خروجی ارسال‌شده توسط سرور (بدون فیلتر اپراتور در کلاینت) نمایش داده می‌شوند؛ هیچ دیتابیس محلی یا لاگ شماره ندارد.
 */
class CallMonitorService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var pollJob: Job? = null
    private var unreportedJob: Job? = null
    private var apiClient: LiveApiClient? = null
    private var bubbleManager: FloatingBubbleManager? = null
    private var lastSeq: Long = 0L
    private var activeSessionGen: Long = -1L
    private var activeAccountKey: String = ""
    private val seenChatIds = LinkedHashSet<String>()
    private val notifiedUnreportedIds = LinkedHashSet<String>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        LiveNotifications.ensureChannels(this)
        bubbleManager = FloatingBubbleManager(this) { payload, onSuccess, onError ->
            handleReportSubmit(payload, onSuccess, onError)
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            LiveNotifications.cancelUserAlerts(this)
            stopMonitoringInternal()
            stopSelf()
            return START_NOT_STICKY
        }

        if (LivePrefsStore.needsRelogin(this)) {
            LiveNotifications.cancelUserAlerts(this)
            LiveNotifications.showNeedsReloginNotification(this)
            stopMonitoringInternal()
            stopSelf()
            return START_NOT_STICKY
        }

        val creds = LivePrefsStore.getCredentials(this)
        if (creds == null || !LivePrefsStore.isMonitorEnabled(this) || !LivePrefsStore.isCrmEnabled(this)) {
            LiveNotifications.cancelUserAlerts(this)
            stopMonitoringInternal()
            stopSelf()
            return START_NOT_STICKY
        }

        val (baseUrl, token) = creds
        val currentGen = LivePrefsStore.getSessionGen(this)
        val currentKey = "${LivePrefsStore.getAccountEmail(this)}|${token.hashCode()}"
        val accountChanged = intent?.action == ACTION_ACCOUNT_CHANGED ||
            activeSessionGen != currentGen ||
            activeAccountKey != currentKey

        if (accountChanged) {
            resetSessionState(baseUrl, token)
            activeSessionGen = currentGen
            activeAccountKey = currentKey
        } else if (apiClient == null) {
            apiClient = LiveApiClient(baseUrl, token)
        }

        if (!startForegroundCompat()) {
            running.set(false)
            stopSelf()
            return START_NOT_STICKY
        }

        running.set(true)

        if (intent?.action == ACTION_SHOW_PORT_SIP_CALL) {
            val phone = LiveHelpers.normalizePhoneDigits(intent.getStringExtra(EXTRA_PHONE))
            if (phone.length >= 10) {
                triggerCallPopupFromPhone(phone)
            }
        }

        startPollLoopIfNeeded(baseUrl, token, currentGen)
        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // در اندروید ۱۵ پس از انقضای مهلت سرویس، باید متوقف و در صورت فعال بودن دوباره راه‌اندازی شود.
        val shouldRestart = LivePrefsStore.isMonitorEnabled(this) &&
            LivePrefsStore.isCrmEnabled(this) &&
            !LivePrefsStore.needsRelogin(this) &&
            LivePrefsStore.hasCredentials(this)
        stopSelf(startId)
        if (shouldRestart) {
            start(applicationContext)
        }
    }

    override fun onDestroy() {
        running.set(false)
        pollJob?.cancel()
        pollJob = null
        unreportedJob?.cancel()
        unreportedJob = null
        bubbleManager?.hideAll()
        bubbleManager = null
        serviceScope.cancel()
        super.onDestroy()
    }

    private fun resetSessionState(baseUrl: String, token: String) {
        pollJob?.cancel()
        pollJob = null
        unreportedJob?.cancel()
        unreportedJob = null
        lastSeq = 0L
        seenChatIds.clear()
        notifiedUnreportedIds.clear()
        bubbleManager?.hideAll()
        LiveNotifications.cancelUserAlerts(this)
        apiClient = LiveApiClient(baseUrl, token)
    }

    private fun startForegroundCompat(): Boolean {
        val notification = LiveNotifications.buildMonitorNotification(this)
        return try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    LiveNotifications.NOTIF_ID_MONITOR,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            } else {
                startForeground(LiveNotifications.NOTIF_ID_MONITOR, notification)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun startPollLoopIfNeeded(baseUrl: String, token: String, sessionGen: Long) {
        if (pollJob?.isActive == true && activeSessionGen == sessionGen) return
        val client = LiveApiClient(baseUrl, token)
        apiClient = client

        pollJob = serviceScope.launch {
            var errorAttempt = 0
            while (
                isActive &&
                sessionGen == activeSessionGen &&
                LivePrefsStore.isMonitorEnabled(this@CallMonitorService) &&
                LivePrefsStore.isCrmEnabled(this@CallMonitorService) &&
                !LivePrefsStore.needsRelogin(this@CallMonitorService)
            ) {
                when (val res = client.fetchEvents(afterSeq = lastSeq, waitSec = 20)) {
                    is LiveApiResult.Success -> {
                        if (sessionGen != activeSessionGen) return@launch
                        errorAttempt = 0
                        val data = res.data
                        val prevAfter = lastSeq
                        lastSeq = LiveHelpers.syncAfterSeq(prevAfter, data.seq)
                        if (prevAfter == 0L && data.items.isEmpty()) {
                            // در شروع اتصال، اگر تماسی (ورودی یا خروجی) هم‌اکنون در حال زنگ‌خوردن/شماره‌گیری است نمایش بده
                            data.active.firstOrNull { it.isDisplayableCall && it.state == "ringing" }?.let { call ->
                                showAndLookup(client, call, sessionGen)
                            }
                        } else {
                            handleEvents(client, data.items, sessionGen)
                            if (prevAfter > 0L && data.chatItems.isNotEmpty()) {
                                handleChatEvents(data.chatItems)
                            }
                        }
                    }
                    is LiveApiResult.Unauthorized -> {
                        if (sessionGen != activeSessionGen) return@launch
                        handleSessionExpired()
                        return@launch
                    }
                    is LiveApiResult.Forbidden -> {
                        if (sessionGen != activeSessionGen) return@launch
                        val msg = "دسترسی تماس زنده برای حساب شما فعال نیست"
                        LivePrefsStore.setLastError(this@CallMonitorService, msg)
                        LivePrefsStore.setMonitorEnabled(this@CallMonitorService, false)
                        LiveNotifications.cancelUserAlerts(this@CallMonitorService)
                        LiveNotifications.showStatusError(this@CallMonitorService, msg)
                        stopMonitoringInternal()
                        stopSelf()
                        return@launch
                    }
                    is LiveApiResult.HttpError, is LiveApiResult.NetworkError -> {
                        val waitMs = LiveHelpers.nextBackoffMs(errorAttempt)
                        errorAttempt++
                        delay(waitMs)
                    }
                }
            }
        }
        startUnreportedLoopIfNeeded(client, sessionGen)
    }

    private fun startUnreportedLoopIfNeeded(client: LiveApiClient, sessionGen: Long) {
        if (unreportedJob?.isActive == true && activeSessionGen == sessionGen) return
        unreportedJob = serviceScope.launch {
            delay(30_000L)
            while (
                isActive &&
                sessionGen == activeSessionGen &&
                LivePrefsStore.isMonitorEnabled(this@CallMonitorService) &&
                LivePrefsStore.isCrmEnabled(this@CallMonitorService) &&
                !LivePrefsStore.needsRelogin(this@CallMonitorService)
            ) {
                when (val res = client.fetchUnreported()) {
                    is LiveApiResult.Success -> {
                        if (sessionGen != activeSessionGen) return@launch
                        val nowMs = System.currentTimeMillis()
                        val pending = res.data.filter { call ->
                            LiveHelpers.shouldNotifyUnreported(call, nowMs, notifiedUnreportedIds)
                        }
                        if (pending.isNotEmpty()) {
                            pending.forEach { rememberBoundedId(notifiedUnreportedIds, it.id) }
                            LiveNotifications.showUnreportedSummaryNotification(this@CallMonitorService, pending)
                        }
                    }
                    is LiveApiResult.Forbidden -> {
                        // بیننده مجوز unreported ندارد؛ بدون خطا متوقف شود
                        return@launch
                    }
                    is LiveApiResult.Unauthorized -> {
                        if (sessionGen != activeSessionGen) return@launch
                        handleSessionExpired()
                        return@launch
                    }
                    is LiveApiResult.HttpError, is LiveApiResult.NetworkError -> {
                        // در دور بعدی دوباره بررسی می‌شود
                    }
                }
                delay(UNREPORTED_POLL_MS)
            }
        }
    }

    private fun handleSessionExpired() {
        val msg = LiveNotifications.RELOGIN_MESSAGE
        LivePrefsStore.setLastError(this@CallMonitorService, msg)
        LivePrefsStore.markNeedsRelogin(this@CallMonitorService)
        LiveNotifications.cancelUserAlerts(this@CallMonitorService)
        LiveNotifications.showNeedsReloginNotification(this@CallMonitorService)
        stopMonitoringInternal()
        stopSelf()
    }

    private fun handleChatEvents(chatItems: List<LiveChatEvent>) {
        val activeName = LivePrefsStore.getAccountName(this@CallMonitorService)
        val activeEmail = LivePrefsStore.getAccountEmail(this@CallMonitorService)
        for (chat in chatItems) {
            if (chat.id.isBlank() || seenChatIds.contains(chat.id)) continue
            rememberBoundedId(seenChatIds, chat.id)
            if (!LiveHelpers.shouldNotifyChat(chat, activeName, activeEmail)) continue
            LiveNotifications.showChatNotification(this@CallMonitorService, chat)
        }
    }

    private fun rememberBoundedId(set: LinkedHashSet<String>, id: String, maxSize: Int = 100) {
        set.add(id)
        while (set.size > maxSize) {
            val it = set.iterator()
            if (it.hasNext()) {
                it.next()
                it.remove()
            } else break
        }
    }

    private fun handleEvents(client: LiveApiClient, items: List<LiveEvent>, sessionGen: Long) {
        for (ev in items) {
            if (ev.seq > lastSeq) lastSeq = ev.seq
            // سرور رویدادهای دیگران را نمی‌فرستد؛ اینجا روی operator فیلتر نمی‌کنیم و ورودی/خروجی را نمایش می‌دهیم
            if (!ev.call.isDisplayableCall) continue
            when (ev.type) {
                "ringing" -> showAndLookup(client, ev.call, sessionGen)
                "answered" -> bubbleManager?.markCallAnswered(ev.call)
                "ended" -> bubbleManager?.markCallEnded(ev.call, missed = false)
                "missed" -> bubbleManager?.markCallEnded(ev.call, missed = true)
            }
        }
    }

    private fun showAndLookup(client: LiveApiClient, call: LiveCall, sessionGen: Long = activeSessionGen) {
        if (sessionGen != activeSessionGen || !LivePrefsStore.isCrmEnabled(this)) return
        val stateLabel = if (call.isOutbound) "در حال شماره‌گیری" else "در حال زنگ خوردن"
        bubbleManager?.showIncomingCall(call, null, stateLabel)
        serviceScope.launch {
            when (val res = client.lookupCustomer(call.displayPhone)) {
                is LiveApiResult.Success -> {
                    if (sessionGen != activeSessionGen) return@launch
                    bubbleManager?.updateLookup(call, res.data)
                }
                is LiveApiResult.Forbidden -> {
                    if (sessionGen != activeSessionGen) return@launch
                    // اگر lookup کد ۴۰۳ برگرداند: فقط شماره + فرم گزارش ساده بدون اطلاعات خرید
                    bubbleManager?.updateLookup(
                        call,
                        LiveLookupResult(
                            found = false,
                            name = "",
                            phone = call.phone,
                            localPhone = call.displayPhone,
                            restricted = true,
                        ),
                    )
                }
                is LiveApiResult.Unauthorized -> {
                    if (sessionGen != activeSessionGen) return@launch
                    handleSessionExpired()
                }
                else -> {
                    if (sessionGen != activeSessionGen) return@launch
                    bubbleManager?.updateLookup(
                        call,
                        LiveLookupResult(
                            found = false,
                            name = "",
                            phone = call.phone,
                            localPhone = call.displayPhone,
                            restricted = false,
                        ),
                    )
                }
            }
        }
    }

    private fun triggerCallPopupFromPhone(localPhone: String) {
        val client = apiClient ?: return
        val syntheticCall = LiveCall(
            id = "portsip_${System.currentTimeMillis()}",
            phone = localPhone,
            localPhone = localPhone,
            direction = "inbound",
            state = "ringing",
            startedAt = System.currentTimeMillis(),
        )
        showAndLookup(client, syntheticCall)
    }

    private fun handleReportSubmit(
        payload: LiveReportPayload,
        onSuccess: () -> Unit,
        onError: (String) -> Unit,
    ) {
        val client = apiClient
        if (client == null) {
            onError("اتصال به سرور برقرار نیست. لطفاً دوباره وارد برنامه شوید.")
            return
        }
        serviceScope.launch {
            var res = client.submitReport(payload)
            if (res is LiveApiResult.NetworkError) {
                // یک بار تلاش مجدد خودکار در صورت خطای شبکه
                delay(1200)
                res = client.submitReport(payload)
            }
            when (res) {
                is LiveApiResult.Success -> onSuccess()
                is LiveApiResult.Unauthorized -> onError("نشست منقضی شده است؛ لطفاً دوباره وارد برنامه شوید.")
                is LiveApiResult.Forbidden -> onError("دسترسی ثبت گزارش برای حساب شما فعال نیست.")
                is LiveApiResult.HttpError -> onError("خطا در ثبت گزارش (کد ${LiveHelpers.toPersianDigits(res.code.toString())}).")
                is LiveApiResult.NetworkError -> onError("ارتباط با سرور برقرار نشد؛ لطفاً اتصال اینترنت را بررسی کنید.")
            }
        }
    }

    private fun stopMonitoringInternal() {
        running.set(false)
        pollJob?.cancel()
        pollJob = null
        unreportedJob?.cancel()
        unreportedJob = null
        bubbleManager?.hideAll()
    }

    companion object {
        const val ACTION_START = "com.example.live.ACTION_START"
        const val ACTION_ACCOUNT_CHANGED = "com.example.live.ACTION_ACCOUNT_CHANGED"
        const val ACTION_STOP = "com.example.live.ACTION_STOP"
        const val ACTION_SHOW_PORT_SIP_CALL = "com.example.live.ACTION_SHOW_PORT_SIP_CALL"
        const val EXTRA_PHONE = "extra_phone"
        private const val UNREPORTED_POLL_MS = 5 * 60_000L

        private val running = AtomicBoolean(false)

        fun isRunning(): Boolean = running.get()

        fun start(context: Context, actionName: String = ACTION_START) {
            val intent = Intent(context, CallMonitorService::class.java).apply {
                action = actionName
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
                // ForegroundServiceStartNotAllowedException در پس‌زمینه برخی دستگاه‌ها
            }
        }

        fun restartForAccountSwitch(context: Context) {
            start(context, ACTION_ACCOUNT_CHANGED)
        }

        fun stop(context: Context) {
            val intent = Intent(context, CallMonitorService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.stopService(intent)
            } catch (_: Exception) {
            }
            running.set(false)
        }

        fun showPortSipIncoming(context: Context, localPhone: String) {
            val intent = Intent(context, CallMonitorService::class.java).apply {
                action = ACTION_SHOW_PORT_SIP_CALL
                putExtra(EXTRA_PHONE, localPhone)
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
            }
        }
    }
}
