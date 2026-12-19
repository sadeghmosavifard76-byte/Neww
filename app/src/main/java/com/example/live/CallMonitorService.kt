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
 * فقط تماس‌های ورودی (direction == "inbound") نمایش داده می‌شوند و هیچ دیتابیس محلی یا لاگ شماره ندارد.
 */
class CallMonitorService : Service() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var pollJob: Job? = null
    private var apiClient: LiveApiClient? = null
    private var bubbleManager: FloatingBubbleManager? = null
    private var lastSeq: Long = 0L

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
            stopMonitoringInternal()
            stopSelf()
            return START_NOT_STICKY
        }

        if (!startForegroundCompat()) {
            running.set(false)
            stopSelf()
            return START_NOT_STICKY
        }

        val creds = LivePrefsStore.getCredentials(this)
        if (creds == null || !LivePrefsStore.isMonitorEnabled(this)) {
            stopMonitoringInternal()
            stopSelf()
            return START_NOT_STICKY
        }

        val (baseUrl, token) = creds
        if (apiClient == null) {
            apiClient = LiveApiClient(baseUrl, token)
        }
        running.set(true)

        if (intent?.action == ACTION_SHOW_PORT_SIP_CALL) {
            val phone = LiveHelpers.normalizePhoneDigits(intent.getStringExtra(EXTRA_PHONE))
            if (phone.length >= 10) {
                triggerCallPopupFromPhone(phone)
            }
        }

        startPollLoopIfNeeded(baseUrl, token)
        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        // در اندروید ۱۵ پس از انقضای مهلت سرویس، باید متوقف و در صورت فعال بودن دوباره راه‌اندازی شود.
        val shouldRestart = LivePrefsStore.isMonitorEnabled(this) && LivePrefsStore.hasCredentials(this)
        stopSelf(startId)
        if (shouldRestart) {
            start(applicationContext)
        }
    }

    override fun onDestroy() {
        running.set(false)
        pollJob?.cancel()
        pollJob = null
        bubbleManager?.hideAll()
        bubbleManager = null
        serviceScope.cancel()
        super.onDestroy()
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

    private fun startPollLoopIfNeeded(baseUrl: String, token: String) {
        if (pollJob?.isActive == true) return
        val client = LiveApiClient(baseUrl, token)
        apiClient = client

        pollJob = serviceScope.launch {
            var errorAttempt = 0
            while (isActive && LivePrefsStore.isMonitorEnabled(this@CallMonitorService)) {
                when (val res = client.fetchEvents(afterSeq = lastSeq, waitSec = 20)) {
                    is LiveApiResult.Success -> {
                        errorAttempt = 0
                        val data = res.data
                        val prevAfter = lastSeq
                        lastSeq = LiveHelpers.syncAfterSeq(prevAfter, data.seq)
                        if (prevAfter == 0L && data.items.isEmpty()) {
                            // در شروع اتصال، اگر تماسی هم‌اکنون در حال زنگ‌خوردن است نمایش بده
                            data.active.firstOrNull { it.isInbound && it.state == "ringing" }?.let { call ->
                                showAndLookup(client, call)
                            }
                        } else {
                            handleEvents(client, data.items)
                        }
                    }
                    is LiveApiResult.Unauthorized -> {
                        val msg = "برای ادامه دوباره وارد برنامه شوید"
                        LivePrefsStore.setLastError(this@CallMonitorService, msg)
                        LivePrefsStore.clearCredentials(this@CallMonitorService)
                        LiveNotifications.showStatusError(this@CallMonitorService, msg)
                        stopMonitoringInternal()
                        stopSelf()
                        return@launch
                    }
                    is LiveApiResult.Forbidden -> {
                        val msg = "دسترسی تماس زنده برای حساب شما فعال نیست"
                        LivePrefsStore.setLastError(this@CallMonitorService, msg)
                        LivePrefsStore.setMonitorEnabled(this@CallMonitorService, false)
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
    }

    private fun handleEvents(client: LiveApiClient, items: List<LiveEvent>) {
        for (ev in items) {
            if (ev.seq > lastSeq) lastSeq = ev.seq
            // فقط تماس‌های ورودی نمایش داده شوند
            if (!ev.call.isInbound) continue
            when (ev.type) {
                "ringing" -> showAndLookup(client, ev.call)
                "answered" -> bubbleManager?.markCallAnswered(ev.call)
                "ended" -> bubbleManager?.markCallEnded(ev.call, missed = false)
                "missed" -> bubbleManager?.markCallEnded(ev.call, missed = true)
            }
        }
    }

    private fun showAndLookup(client: LiveApiClient, call: LiveCall) {
        bubbleManager?.showIncomingCall(call, null)
        serviceScope.launch {
            when (val res = client.lookupCustomer(call.displayPhone)) {
                is LiveApiResult.Success -> {
                    bubbleManager?.updateLookup(call, res.data)
                }
                is LiveApiResult.Forbidden -> {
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
                    val msg = "برای ادامه دوباره وارد برنامه شوید"
                    LivePrefsStore.setLastError(this@CallMonitorService, msg)
                    LivePrefsStore.clearCredentials(this@CallMonitorService)
                    LiveNotifications.showStatusError(this@CallMonitorService, msg)
                    stopMonitoringInternal()
                    stopSelf()
                }
                else -> {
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
        bubbleManager?.hideAll()
    }

    companion object {
        const val ACTION_START = "com.example.live.ACTION_START"
        const val ACTION_STOP = "com.example.live.ACTION_STOP"
        const val ACTION_SHOW_PORT_SIP_CALL = "com.example.live.ACTION_SHOW_PORT_SIP_CALL"
        const val EXTRA_PHONE = "extra_phone"

        private val running = AtomicBoolean(false)

        fun isRunning(): Boolean = running.get()

        fun start(context: Context) {
            val intent = Intent(context, CallMonitorService::class.java).apply {
                action = ACTION_START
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
