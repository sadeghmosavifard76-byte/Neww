package com.example.live

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.animation.DecelerateInterpolator
import android.widget.FrameLayout
import android.widget.TextView
import com.example.MainActivity
import kotlin.math.abs

/**
 * مدیریت حباب شناور تماس زنده روی صفحه با قابلیت کشیدن و چسبیدن به لبه.
 * اگر کاربر مجوز SYSTEM_ALERT_WINDOW نداشته باشد، اعلان heads-up جایگزین نشان داده می‌شود.
 */
class FloatingBubbleManager(
    private val context: Context,
    private val onSubmitReport: (
        payload: LiveReportPayload,
        onSuccess: () -> Unit,
        onError: (String) -> Unit,
    ) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager

    private var bubbleView: View? = null
    private var bubbleParams: WindowManager.LayoutParams? = null
    private var currentCall: LiveCall? = null
    private var currentLookup: LiveLookupResult? = null
    private var isRinging: Boolean = false
    private var hideRunnable: Runnable? = null

    private val panel = QuickReportPanel(
        context = context,
        windowManager = windowManager,
        onClose = {
            // بعد از بستن پنل، اگر تماس تمام شده باشد همچنان تا زمان تایمر ۹۰ ثانیه حباب می‌ماند
        },
        onOpenProfile = { localDigits ->
            openMainActivityWithProfile(localDigits)
            hideAll()
        },
        onSubmit = { payload, onSuccess, onError ->
            onSubmitReport(
                payload,
                {
                    onSuccess()
                    fadeOutAndRemoveBubble()
                },
                onError,
            )
        },
    )

    fun canDrawOverlays(): Boolean {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    }

    fun showIncomingCall(call: LiveCall, lookup: LiveLookupResult?, stateLabel: String = "در حال زنگ خوردن") {
        mainHandler.post {
            cancelHideTimer()
            val isSameCall = currentCall?.id == call.id && call.id.isNotEmpty() ||
                currentCall?.displayPhone == call.displayPhone && call.displayPhone.isNotEmpty()
            if (!isSameCall) {
                currentLookup = null
            }
            currentCall = call
            if (lookup != null) currentLookup = lookup
            isRinging = call.state == "ringing"

            if (!canDrawOverlays()) {
                LiveNotifications.showCallHeadsUp(context, call.displayPhone, currentLookup, stateLabel, call.isOutbound)
                return@post
            }

            ensureBubbleVisible()
            updateBubbleAppearance()
            if (panel.isShowing) {
                panel.updateCustomer(call, currentLookup)
            }
        }
    }

    fun updateLookup(call: LiveCall, lookup: LiveLookupResult) {
        mainHandler.post {
            if (currentCall?.phone == call.phone || currentCall?.id == call.id) {
                currentLookup = lookup
                if (!canDrawOverlays()) {
                    val activeCall = currentCall ?: call
                    val stateText = when (activeCall.state) {
                        "answered" -> "در حال مکالمه"
                        "ended" -> "پایان تماس"
                        "missed" -> if (activeCall.isOutbound) "پاسخ داده نشد" else "از دست رفته"
                        else -> if (activeCall.isOutbound) "در حال شماره‌گیری" else "در حال زنگ خوردن"
                    }
                    LiveNotifications.showCallHeadsUp(context, call.displayPhone, lookup, stateText, activeCall.isOutbound)
                    return@post
                }
                if (panel.isShowing) {
                    panel.updateCustomer(currentCall ?: call, lookup)
                }
            }
        }
    }

    fun markCallEnded(call: LiveCall, missed: Boolean) {
        mainHandler.post {
            currentCall = call
            isRinging = false
            updateBubbleAppearance()

            if (!canDrawOverlays()) {
                val endLabel = when {
                    missed && call.isOutbound -> "تماس خروجی بی‌پاسخ"
                    missed -> "تماس از دست رفته"
                    call.isOutbound -> "تماس خروجی تمام شد"
                    else -> "تماس تمام شد"
                }
                LiveNotifications.showCallHeadsUp(
                    context,
                    call.displayPhone,
                    currentLookup,
                    endLabel,
                    call.isOutbound,
                )
            }
            // بعد از پایان/ازدست‌رفتن تماس تا ۹۰ ثانیه برای ثبت گزارش باقی می‌ماند
            scheduleFadeOut(POST_CALL_KEEP_MS)
        }
    }

    fun markCallAnswered(call: LiveCall) {
        mainHandler.post {
            currentCall = call
            isRinging = false
            cancelHideTimer()
            updateBubbleAppearance()
        }
    }

    fun hideAll() {
        mainHandler.post {
            cancelHideTimer()
            panel.dismiss()
            removeBubbleImmediate()
            LiveNotifications.cancelCallAlert(context)
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun ensureBubbleVisible() {
        if (bubbleView != null) return

        val sizePx = dp(60)
        val container = FrameLayout(context).apply {
            alpha = 0f
        }

        val circle = TextView(context).apply {
            text = "📞"
            textSize = 22f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(COL_BURGUNDY)
                setStroke(dp(2), COL_GOLD)
            }
            elevation = dp(8).toFloat()
            layoutParams = FrameLayout.LayoutParams(sizePx, sizePx)
        }
        container.addView(circle)

        val dot = View(context).apply {
            tag = "ring_dot"
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(COL_GOLD)
                setStroke(dp(1), Color.WHITE)
            }
            layoutParams = FrameLayout.LayoutParams(dp(14), dp(14)).apply {
                gravity = Gravity.TOP or Gravity.END
                topMargin = dp(2)
                marginEnd = dp(2)
            }
        }
        container.addView(dot)

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val dm = context.resources.displayMetrics
        val params = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dm.widthPixels - sizePx - dp(12)
            y = dp(180)
        }

        var downRawX = 0f
        var downRawY = 0f
        var downX = 0
        var downY = 0
        var dragging = false
        val touchSlop = dp(8)

        container.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = event.rawX
                    downRawY = event.rawY
                    downX = params.x
                    downY = params.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (event.rawX - downRawX).toInt()
                    val dy = (event.rawY - downRawY).toInt()
                    if (!dragging && (abs(dx) > touchSlop || abs(dy) > touchSlop)) {
                        dragging = true
                    }
                    if (dragging) {
                        val metrics = context.resources.displayMetrics
                        params.x = (downX + dx).coerceIn(0, metrics.widthPixels - sizePx)
                        params.y = (downY + dy).coerceIn(dp(24), metrics.heightPixels - sizePx - dp(48))
                        try {
                            windowManager.updateViewLayout(v, params)
                        } catch (_: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragging) {
                        togglePanel()
                    } else {
                        snapToNearestEdge(v, params, sizePx)
                    }
                    true
                }
                else -> false
            }
        }

        try {
            windowManager.addView(container, params)
            bubbleView = container
            bubbleParams = params
            container.animate().alpha(1f).setDuration(220).start()
        } catch (_: Exception) {
            bubbleView = null
            bubbleParams = null
        }
    }

    private fun snapToNearestEdge(view: View, params: WindowManager.LayoutParams, sizePx: Int) {
        val screenW = context.resources.displayMetrics.widthPixels
        val margin = dp(10)
        val targetX = if (params.x + sizePx / 2 < screenW / 2) margin else screenW - sizePx - margin
        val startX = params.x
        ValueAnimator.ofInt(startX, targetX).apply {
            duration = 200
            interpolator = DecelerateInterpolator()
            addUpdateListener { anim ->
                params.x = anim.animatedValue as Int
                try {
                    windowManager.updateViewLayout(view, params)
                } catch (_: Exception) {
                }
            }
            start()
        }
    }

    private fun updateBubbleAppearance() {
        val v = bubbleView ?: return
        val dot = v.findViewWithTag<View>("ring_dot")
        dot?.visibility = if (isRinging) View.VISIBLE else View.GONE
    }

    private fun togglePanel() {
        val call = currentCall ?: return
        if (panel.isShowing) {
            panel.dismiss()
        } else {
            panel.show(call, currentLookup)
        }
    }

    private fun scheduleFadeOut(delayMs: Long) {
        cancelHideTimer()
        val r = Runnable { fadeOutAndRemoveBubble() }
        hideRunnable = r
        mainHandler.postDelayed(r, delayMs)
    }

    private fun cancelHideTimer() {
        hideRunnable?.let { mainHandler.removeCallbacks(it) }
        hideRunnable = null
    }

    private fun fadeOutAndRemoveBubble() {
        mainHandler.post {
            cancelHideTimer()
            panel.dismiss()
            val v = bubbleView ?: return@post
            v.animate()
                .alpha(0f)
                .setDuration(280)
                .withEndAction {
                    removeBubbleImmediate()
                }
                .start()
        }
    }

    private fun removeBubbleImmediate() {
        val v = bubbleView ?: return
        bubbleView = null
        bubbleParams = null
        currentCall = null
        currentLookup = null
        try {
            windowManager.removeView(v)
        } catch (_: Exception) {
        }
    }

    private fun openMainActivityWithProfile(localDigits: String) {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (localDigits.isNotEmpty()) {
                putExtra(LiveNotifications.EXTRA_OPEN_PROFILE_PHONE, localDigits)
            }
        }
        try {
            context.startActivity(intent)
        } catch (_: Exception) {
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            context.resources.displayMetrics,
        ).toInt()

    private companion object {
        const val POST_CALL_KEEP_MS = 90_000L
        val COL_BURGUNDY = Color.parseColor("#750D27")
        val COL_GOLD = Color.parseColor("#C5A15B")
    }
}
