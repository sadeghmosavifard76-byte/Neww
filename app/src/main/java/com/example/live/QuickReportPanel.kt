package com.example.live

import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import com.example.R

/**
 * پنل بازشوی راست‌چین ثبت سریع گزارش تماس زنده (تم کرم / زرشکی / طلایی).
 * بدون هیچ لاگ یا ذخیره‌سازی محلی شماره و یادداشت مشتری.
 */
class QuickReportPanel(
    private val context: Context,
    private val windowManager: WindowManager,
    private val onClose: () -> Unit,
    private val onOpenProfile: (String) -> Unit,
    private val onSubmit: (
        payload: LiveReportPayload,
        onSuccess: () -> Unit,
        onError: (String) -> Unit,
    ) -> Unit,
) {
    private var rootView: View? = null
    private var currentCall: LiveCall? = null
    private var currentLookup: LiveLookupResult? = null
    private var selectedTopic: String = LiveTopics.DEFAULT.first()
    private var selectedResult: LiveResultOption = LiveResultOption.ANSWERED
    private var selectedFollowUpDays: Int = 0
    private var summaryExpanded: Boolean = false
    private var isSubmitting: Boolean = false

    private var nameView: TextView? = null
    private var phoneView: TextView? = null
    private var tierView: TextView? = null
    private var summaryToggleView: TextView? = null
    private var summaryDetailsContainer: LinearLayout? = null
    private var summarySectionContainer: LinearLayout? = null
    private var orderExtraContainer: LinearLayout? = null
    private var productInput: EditText? = null
    private var amountInput: EditText? = null
    private var summaryInput: EditText? = null
    private var errorView: TextView? = null
    private var submitBtn: Button? = null

    private val topicChips = mutableListOf<Pair<String, TextView>>()
    private val resultChips = mutableListOf<Pair<LiveResultOption, TextView>>()
    private val followChips = mutableListOf<Pair<Int, TextView>>()

    private val font: Typeface? by lazy {
        try {
            ResourcesCompat.getFont(context, R.font.vazirmatn)
        } catch (_: Exception) {
            null
        }
    }

    val isShowing: Boolean get() = rootView != null

    fun show(call: LiveCall, lookup: LiveLookupResult?) {
        currentCall = call
        currentLookup = lookup
        if (rootView != null) {
            bindCustomerData()
            return
        }
        selectedTopic = LiveTopics.DEFAULT.first()
        selectedResult = LiveResultOption.ANSWERED
        selectedFollowUpDays = 0
        summaryExpanded = false
        isSubmitting = false

        val panel = buildLayout()
        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val dm = context.resources.displayMetrics
        val panelWidth = (dm.widthPixels - dp(24)).coerceAtMost(dp(420))
        val params = WindowManager.LayoutParams(
            panelWidth,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(48)
            softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
        }

        try {
            windowManager.addView(panel, params)
            rootView = panel
            bindCustomerData()
        } catch (_: Exception) {
            rootView = null
        }
    }

    fun updateCustomer(call: LiveCall, lookup: LiveLookupResult?) {
        currentCall = call
        currentLookup = lookup
        if (rootView != null) {
            bindCustomerData()
        }
    }

    fun dismiss() {
        val v = rootView ?: return
        rootView = null
        try {
            windowManager.removeView(v)
        } catch (_: Exception) {
            // View already detached
        }
        topicChips.clear()
        resultChips.clear()
        followChips.clear()
    }

    private fun buildLayout(): View {
        val outer = FrameLayout(context).apply {
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }

        val card = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            background = roundedBg(COL_IVORY, dp(18).toFloat(), COL_GOLD, dp(1).coerceAtLeast(1))
            elevation = dp(10).toFloat()
            setPadding(dp(14), dp(12), dp(14), dp(14))
        }

        // نوار بالا: نام، شماره، سطح مشتری، بستن
        val header = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }

        val headerInfo = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }

        val nameRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        nameView = styledText("", 15f, COL_INK, bold = true).apply {
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }
        tierView = styledText("", 11f, COL_BURGUNDY, bold = true).apply {
            background = roundedBg(COL_GOLD_SOFT, dp(10).toFloat(), COL_GOLD, dp(1))
            setPadding(dp(8), dp(2), dp(8), dp(2))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                marginStart = dp(6)
            }
        }
        nameRow.addView(nameView)
        nameRow.addView(tierView)

        phoneView = styledText("", 13f, COL_MUTED, bold = false).apply {
            textDirection = View.TEXT_DIRECTION_LTR
            gravity = Gravity.START
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(2)
            }
        }

        headerInfo.addView(nameRow)
        headerInfo.addView(phoneView)

        val closeBtn = styledText("✕", 18f, COL_BURGUNDY, bold = true).apply {
            gravity = Gravity.CENTER
            minimumWidth = dp(48)
            minimumHeight = dp(48)
            background = roundedBg(COL_SURFACE, dp(24).toFloat(), COL_BORDER, 1)
            setOnClickListener {
                dismiss()
                onClose()
            }
        }
        header.addView(headerInfo)
        header.addView(closeBtn)
        card.addView(header)

        val scroll = ScrollView(context).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(8)
            }
            isVerticalScrollBarEnabled = true
        }
        val maxScrollHeight = (context.resources.displayMetrics.heightPixels * 0.62f).toInt()
        val body = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
        }

        // خلاصه مشتری بازشو (پیش‌فرض یک خطی؛ اگر lookup=403 باشد کامل پنهان می‌شود)
        val sumBox = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            background = roundedBg(COL_SURFACE, dp(12).toFloat(), COL_BORDER, 1)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                bottomMargin = dp(10)
            }
        }
        summarySectionContainer = sumBox

        summaryToggleView = styledText("", 12f, COL_INK, bold = true).apply {
            minimumHeight = dp(36)
            gravity = Gravity.CENTER_VERTICAL
            setOnClickListener {
                summaryExpanded = !summaryExpanded
                bindCustomerSummary()
            }
        }
        summaryDetailsContainer = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setPadding(0, dp(4), 0, 0)
        }
        sumBox.addView(summaryToggleView)
        sumBox.addView(summaryDetailsContainer)
        body.addView(sumBox)

        // موضوع تماس
        body.addView(sectionLabel("موضوع تماس"))
        val topicRow = buildChipStrip()
        val topicInner = topicRow.getChildAt(0) as LinearLayout
        LiveTopics.DEFAULT.forEach { topic ->
            val chip = createChip(topic) {
                selectedTopic = topic
                refreshChipStyles()
            }
            topicChips.add(topic to chip)
            topicInner.addView(chip)
        }
        body.addView(topicRow)

        // نتیجه تماس
        body.addView(sectionLabel("نتیجه تماس"))
        val resultRow = buildChipStrip()
        val resultInner = resultRow.getChildAt(0) as LinearLayout
        LiveResultOption.entries.forEach { opt ->
            val chip = createChip(opt.labelFa) {
                selectedResult = opt
                refreshChipStyles()
                orderExtraContainer?.visibility = if (opt.isOrder) View.VISIBLE else View.GONE
            }
            resultChips.add(opt to chip)
            resultInner.addView(chip)
        }
        body.addView(resultRow)

        // فیلدهای اختیاری سفارش جدید (فقط وقتی «سفارش ثبت شد» انتخاب شود)
        val orderExtra = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(8)
            }
        }
        productInput = createInput("محصول (اختیاری)", InputType.TYPE_CLASS_TEXT).apply {
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.2f).apply {
                marginEnd = dp(6)
            }
        }
        amountInput = createInput("مبلغ تقریبی (تومان)", InputType.TYPE_CLASS_NUMBER).apply {
            textDirection = View.TEXT_DIRECTION_LTR
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        orderExtra.addView(productInput)
        orderExtra.addView(amountInput)
        orderExtraContainer = orderExtra
        body.addView(orderExtra)

        // یادآوری پیگیری
        body.addView(sectionLabel("یادآوری پیگیری"))
        val followRow = buildChipStrip()
        val followInner = followRow.getChildAt(0) as LinearLayout
        LiveFollowUps.OPTIONS.forEach { (label, days) ->
            val chip = createChip(label) {
                selectedFollowUpDays = days
                refreshChipStyles()
            }
            followChips.add(days to chip)
            followInner.addView(chip)
        }
        body.addView(followRow)

        // خلاصه کوتاه
        body.addView(sectionLabel("خلاصه کوتاه"))
        summaryInput = createInput("توضیح مختصر مکالمه…", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE).apply {
            minLines = 2
            maxLines = 3
            gravity = Gravity.TOP or Gravity.START
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }
        body.addView(summaryInput)

        // پیام خطا
        errorView = styledText("", 12f, COL_ERR, bold = true).apply {
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(8)
            }
        }
        body.addView(errorView)

        scroll.addView(body)
        // محدود کردن حداکثر ارتفاع تا دکمه‌های پایین همیشه روی صفحه بمانند
        scroll.post {
            if (scroll.height > maxScrollHeight) {
                scroll.layoutParams = (scroll.layoutParams as LinearLayout.LayoutParams).apply {
                    height = maxScrollHeight
                }
            }
        }
        card.addView(scroll)

        // دکمه‌های اقدام پایین: ثبت گزارش (بزرگ) + جزئیات بیشتر
        val actions = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(12)
            }
        }

        val submit = Button(context).apply {
            text = "ثبت گزارش"
            textSize = 14f
            setTextColor(Color.WHITE)
            typeface = font ?: Typeface.DEFAULT_BOLD
            isAllCaps = false
            minimumHeight = dp(50)
            background = roundedBg(COL_BURGUNDY, dp(12).toFloat(), COL_GOLD, dp(1))
            layoutParams = LinearLayout.LayoutParams(0, dp(50), 1.4f).apply {
                marginEnd = dp(8)
            }
            setOnClickListener { handleSubmit() }
        }
        submitBtn = submit

        val moreBtn = Button(context).apply {
            text = "جزئیات بیشتر"
            textSize = 13f
            setTextColor(COL_BURGUNDY)
            typeface = font ?: Typeface.DEFAULT_BOLD
            isAllCaps = false
            minimumHeight = dp(50)
            background = roundedBg(COL_SURFACE, dp(12).toFloat(), COL_BORDER, 1)
            layoutParams = LinearLayout.LayoutParams(0, dp(50), 1f)
            setOnClickListener {
                val rawPhone = currentCall?.displayPhone.orEmpty()
                dismiss()
                onOpenProfile(LiveHelpers.normalizePhoneDigits(LiveHelpers.toLocalPhone(rawPhone)))
            }
        }

        actions.addView(submit)
        actions.addView(moreBtn)
        card.addView(actions)

        outer.addView(card)
        refreshChipStyles()
        return outer
    }

    private fun handleSubmit() {
        if (isSubmitting) return
        val call = currentCall ?: return
        val lookup = currentLookup
        val (serverResult, finalSummary) = LiveHelpers.mapResultToServer(
            option = selectedResult,
            product = productInput?.text?.toString().orEmpty(),
            approxAmountRaw = amountInput?.text?.toString().orEmpty(),
            rawSummary = summaryInput?.text?.toString().orEmpty(),
        )

        val payload = LiveReportPayload(
            phone = call.phone.ifBlank { call.localPhone },
            name = lookup?.name.orEmpty(),
            topic = selectedTopic,
            result = serverResult,
            summary = finalSummary,
            followUpDays = selectedFollowUpDays,
            direction = if (call.isOutbound) "outbound" else "inbound",
            durationSec = call.durationSec,
            callId = call.id,
        )

        isSubmitting = true
        errorView?.visibility = View.GONE
        submitBtn?.isEnabled = false
        submitBtn?.text = "در حال ثبت…"

        onSubmit(
            payload,
            {
                isSubmitting = false
                dismiss()
            },
            { errMsg ->
                isSubmitting = false
                submitBtn?.isEnabled = true
                submitBtn?.text = "ثبت گزارش"
                errorView?.text = errMsg
                errorView?.visibility = View.VISIBLE
            },
        )
    }

    private fun bindCustomerData() {
        val call = currentCall ?: return
        val lookup = currentLookup
        val phoneDisplay = LiveHelpers.formatPhoneFa(call.displayPhone)
        val displayName = when {
            lookup == null -> "در حال دریافت…"
            lookup.restricted -> if (call.isOutbound) "تماس خروجی" else "تماس ورودی"
            lookup.name.isNotBlank() -> lookup.name
            lookup.found -> "مشتری بدون نام"
            else -> "شماره جدید"
        }
        nameView?.text = displayName
        phoneView?.text = phoneDisplay

        if (lookup == null || lookup.restricted) {
            tierView?.visibility = View.GONE
        } else {
            tierView?.visibility = View.VISIBLE
            tierView?.text = LiveHelpers.tierLabelFa(lookup.tier)
        }
        bindCustomerSummary()
    }

    private fun bindCustomerSummary() {
        val lookup = currentLookup
        val container = summarySectionContainer ?: return
        val toggle = summaryToggleView ?: return
        val details = summaryDetailsContainer ?: return

        if (lookup == null) {
            container.visibility = View.VISIBLE
            toggle.text = "در حال دریافت سوابق مشتری…"
            details.visibility = View.GONE
            return
        }
        if (lookup.restricted) {
            // اگر lookup کد ۴۰۳ برگرداند، اطلاعات خرید نمایش داده نمی‌شود
            container.visibility = View.GONE
            return
        }
        container.visibility = View.VISIBLE
        if (!lookup.found) {
            toggle.text = "مشتری جدید — سابقه سفارش ثبت نشده است"
            details.visibility = View.GONE
            return
        }

        val arrow = if (summaryExpanded) "▴" else "▾"
        val summaryOneLine = buildString {
            append("${LiveHelpers.formatCountFa(lookup.orderCount)} سفارش")
            append(" · ${LiveHelpers.formatTomanFa(lookup.totalSpent)}")
            if (lookup.openOrders > 0) {
                append(" · ${LiveHelpers.formatCountFa(lookup.openOrders)} باز")
            }
            append("  $arrow")
        }
        toggle.text = summaryOneLine

        details.removeAllViews()
        if (summaryExpanded) {
            details.visibility = View.VISIBLE
            details.addView(detailRow("تعداد سفارش‌ها", LiveHelpers.formatCountFa(lookup.orderCount)))
            details.addView(detailRow("مجموع خرید", LiveHelpers.formatTomanFa(lookup.totalSpent)))
            details.addView(detailRow("سفارش‌های باز", LiveHelpers.formatCountFa(lookup.openOrders)))
            lookup.lastOrder?.let { lo ->
                val txt = buildString {
                    if (lo.product.isNotBlank()) append(lo.product) else append("سفارش")
                    append(" — ${LiveHelpers.formatTomanFa(lo.amount)}")
                    append(" (${LiveHelpers.orderStatusLabelFa(lo.status)})")
                    if (lo.date.isNotBlank()) append(" · ${LiveHelpers.toPersianDigits(lo.date)}")
                }
                details.addView(detailRow("آخرین سفارش", txt))
            }
            if (lookup.lastNote.isNotBlank()) {
                details.addView(detailRow("آخرین یادداشت", lookup.lastNote))
            }
        } else {
            details.visibility = View.GONE
        }
    }

    private fun refreshChipStyles() {
        topicChips.forEach { (value, view) ->
            styleChip(view, value == selectedTopic)
        }
        resultChips.forEach { (opt, view) ->
            styleChip(view, opt == selectedResult)
        }
        followChips.forEach { (days, view) ->
            styleChip(view, days == selectedFollowUpDays)
        }
    }

    private fun styleChip(view: TextView, selected: Boolean) {
        if (selected) {
            view.setTextColor(Color.WHITE)
            view.background = roundedBg(COL_BURGUNDY, dp(14).toFloat(), COL_GOLD, dp(1))
        } else {
            view.setTextColor(COL_INK)
            view.background = roundedBg(COL_SURFACE, dp(14).toFloat(), COL_BORDER, 1)
        }
    }

    private fun createChip(label: String, onClick: () -> Unit): TextView {
        return styledText(label, 12f, COL_INK, bold = true).apply {
            gravity = Gravity.CENTER
            minimumHeight = dp(44)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                dp(44),
            ).apply {
                marginEnd = dp(6)
            }
            setOnClickListener { onClick() }
        }
    }

    private fun buildChipStrip(): HorizontalScrollView {
        val scroll = HorizontalScrollView(context).apply {
            isHorizontalScrollBarEnabled = false
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            )
        }
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(0, dp(2), 0, dp(2))
        }
        scroll.addView(row)
        return scroll
    }

    private fun createInput(hintText: String, inputTypeFlags: Int): EditText {
        return EditText(context).apply {
            hint = hintText
            textSize = 13f
            setTextColor(COL_INK)
            setHintTextColor(COL_MUTED)
            typeface = font ?: Typeface.DEFAULT
            inputType = inputTypeFlags
            minimumHeight = dp(48)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = roundedBg(COL_SURFACE, dp(10).toFloat(), COL_BORDER, 1)
        }
    }

    private fun sectionLabel(text: String): TextView {
        return styledText(text, 12f, COL_MUTED, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(8)
                bottomMargin = dp(4)
            }
        }
    }

    private fun detailRow(label: String, value: String): TextView {
        return styledText("$label: $value", 12f, COL_INK, bold = false).apply {
            setPadding(0, dp(2), 0, dp(2))
        }
    }

    private fun styledText(text: String, sizeSp: Float, color: Int, bold: Boolean): TextView {
        return TextView(context).apply {
            this.text = text
            setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
            setTextColor(color)
            val baseFont = font
            typeface = when {
                baseFont != null && bold -> Typeface.create(baseFont, Typeface.BOLD)
                baseFont != null -> baseFont
                bold -> Typeface.DEFAULT_BOLD
                else -> Typeface.DEFAULT
            }
        }
    }

    private fun roundedBg(fill: Int, radiusPx: Float, strokeColor: Int, strokePx: Int): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = radiusPx
            setColor(fill)
            if (strokePx > 0) setStroke(strokePx, strokeColor)
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            context.resources.displayMetrics,
        ).toInt()

    private companion object {
        val COL_BURGUNDY = Color.parseColor("#750D27")
        val COL_GOLD = Color.parseColor("#C5A15B")
        val COL_GOLD_SOFT = Color.parseColor("#F7EFE0")
        val COL_IVORY = Color.parseColor("#F5EFE6")
        val COL_SURFACE = Color.parseColor("#FFFCF8")
        val COL_INK = Color.parseColor("#2A0D14")
        val COL_MUTED = Color.parseColor("#6B4C54")
        val COL_BORDER = Color.parseColor("#E1D5C6")
        val COL_ERR = Color.parseColor("#A52A42")
    }
}
