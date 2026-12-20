package com.example.live

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import kotlin.math.min

/**
 * مدل‌های داده و توابع کمکی خالص برای قابلیت حباب شناور تماس زنده.
 * هیچ‌گونه لاگ یا ذخیره‌سازی محلی شماره و متن تماس در این فایل انجام نمی‌شود.
 */
data class LiveCall(
    val id: String,
    val phone: String,
    val localPhone: String,
    val direction: String,
    val state: String,
    val ext: String = "",
    val operator: String = "",
    val startedAt: Long = 0L,
    val updatedAt: Long = 0L,
    val answeredAt: Long = 0L,
    val endedAt: Long = 0L,
    val durationSec: Int = 0,
) {
    val isInbound: Boolean get() = direction == "inbound"
    val isOutbound: Boolean get() = direction == "outbound"
    val isDisplayableCall: Boolean get() = isInbound || isOutbound
    val directionLabelFa: String get() = if (isOutbound) "تماس خروجی" else "تماس ورودی"
    val displayPhone: String get() = localPhone.ifBlank { phone }
}

data class LiveEvent(
    val seq: Long,
    val type: String, // ringing | answered | ended | missed
    val call: LiveCall,
)

data class LiveChatEvent(
    val id: String,
    val from: String,
    val dmTo: String = "",
    val channelId: String = "",
    val preview: String = "",
)

data class LiveUnreportedCall(
    val id: String,
    val phone: String,
    val direction: String = "inbound",
    val endedAt: Long = 0L,
    val durationSec: Int = 0,
) {
    val isOutbound: Boolean get() = direction == "outbound"
    val localPhone: String get() = LiveHelpers.toLocalPhone(phone)
    val displayPhone: String get() = localPhone.ifBlank { phone }
}

data class LiveEventsResponse(
    val seq: Long,
    val items: List<LiveEvent>,
    val active: List<LiveCall>,
    val chatItems: List<LiveChatEvent> = emptyList(),
)

data class LiveLastOrder(
    val date: String,
    val product: String,
    val status: String,
    val amount: Long,
)

data class LiveRecentCall(
    val date: String,
    val time: String,
    val topic: String,
    val result: String,
    val summary: String,
)

data class LiveLookupResult(
    val found: Boolean,
    val name: String,
    val phone: String,
    val localPhone: String,
    val code: String = "",
    val tier: String = "new",
    val orderCount: Int = 0,
    val totalSpent: Long = 0L,
    val openOrders: Int = 0,
    val lastOrder: LiveLastOrder? = null,
    val recentCalls: List<LiveRecentCall> = emptyList(),
    val lastNote: String = "",
    val restricted: Boolean = false,
) {
    val displayPhone: String get() = localPhone.ifBlank { phone }
}

data class LiveReportPayload(
    val phone: String,
    val name: String,
    val topic: String,
    val result: String,
    val summary: String,
    val followUpDays: Int,
    val direction: String = "inbound",
    val durationSec: Int = 0,
    val callId: String = "",
)

enum class LiveResultOption(
    val labelFa: String,
    val serverValue: String,
    val isOrder: Boolean = false,
    val isReferred: Boolean = false,
) {
    ANSWERED("پاسخ داده شد", "پاسخ داد"),
    FOLLOW_UP("نیاز به پیگیری", "درخواست پیگیری مجدد"),
    ORDER_PLACED("سفارش ثبت شد", "منجر به خرید شد", isOrder = true),
    REFERRED("ارجاع داده شد", "پاسخ داد", isReferred = true),
    NO_ANSWER("بی‌پاسخ", "عدم پاسخ"),
}

sealed interface LiveApiResult<out T> {
    data class Success<T>(val data: T) : LiveApiResult<T>
    data class Unauthorized(val code: Int = 401) : LiveApiResult<Nothing>
    data class Forbidden(val code: Int = 403) : LiveApiResult<Nothing>
    data class HttpError(val code: Int) : LiveApiResult<Nothing>
    data class NetworkError(val reason: String = "") : LiveApiResult<Nothing>
}

object LiveTopics {
    val DEFAULT: List<String> = listOf(
        "پیگیری سفارش",
        "سفارش جدید",
        "تعویض / مرجوعی",
        "استعلام قیمت",
        "پشتیبانی",
    )
}

object LiveFollowUps {
    val OPTIONS: List<Pair<String, Int>> = listOf(
        "بدون" to 0,
        "فردا" to 1,
        "۳ روز" to 3,
        "۱ هفته" to 7,
    )
}

object LiveHelpers {
    private val PERSIAN_DIGITS = charArrayOf('۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹')
    private val PHONE_CANDIDATE_REGEX = Regex("""(?:\+?98|0098|0)[\s\-()]*9(?:[\s\-()]*\d){9}|(?:\+?98|0098|0)[\s\-()]*[1-8](?:[\s\-()]*\d){8,9}""")
    const val BACKOFF_MIN_MS = 2_000L
    const val BACKOFF_MAX_MS = 30_000L

    fun toAsciiDigits(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        val sb = StringBuilder(raw.length)
        for (ch in raw) {
            when (ch) {
                in '۰'..'۹' -> sb.append(('0' + (ch - '۰')))
                in '٠'..'٩' -> sb.append(('0' + (ch - '٠')))
                else -> sb.append(ch)
            }
        }
        return sb.toString()
    }

    fun toPersianDigits(raw: String?): String {
        if (raw.isNullOrEmpty()) return ""
        val sb = StringBuilder(raw.length)
        for (ch in raw) {
            if (ch in '0'..'9') sb.append(PERSIAN_DIGITS[ch - '0'])
            else sb.append(ch)
        }
        return sb.toString()
    }

    /** فقط ارقام ASCII شماره را نگه می‌دارد (برای درخواست API و پیوند پروفایل). */
    fun normalizePhoneDigits(raw: String?): String {
        return toAsciiDigits(raw).filter { it in '0'..'9' }
    }

    /** تبدیل شماره بین‌المللی (98...) به شکل محلی با حفظ صفر اول (09...). */
    fun toLocalPhone(raw: String?): String {
        val d = normalizePhoneDigits(raw)
        if (d.isEmpty()) return ""
        if (d.startsWith("0098") && d.length >= 13) return "0${d.substring(4)}"
        if (d.startsWith("98") && d.length >= 12) return "0${d.substring(2)}"
        return d
    }

    /**
     * نمایش خوانای شماره تلفن با ارقام فارسی، حفظ صفر اول و بدون جداکننده هزارگان:
     * مثال: "09123456789" -> "۰۹۱۲ ۳۴۵ ۶۷۸۹"
     */
    fun formatPhoneFa(raw: String?): String {
        val local = toLocalPhone(raw)
        if (local.isEmpty()) return "—"
        val grouped = when {
            local.length == 11 && local.startsWith("09") ->
                "${local.substring(0, 4)} ${local.substring(4, 7)} ${local.substring(7, 11)}"
            local.length == 11 && local.startsWith("0") ->
                "${local.substring(0, 3)} ${local.substring(3, 7)} ${local.substring(7, 11)}"
            else -> local
        }
        return toPersianDigits(grouped)
    }

    /**
     * نمایش خوانای شماره تلفن در اعلان با ارقام لاتین و نشانه‌ی ایزوله‌ی چپ‌به‌راست (LTR isolate)
     * تا ترتیب ارقام داخل متن فارسی جابه‌جا نشود: مثال "0919 138 3227".
     */
    fun formatPhoneNotificationLtr(raw: String?): String {
        val local = toLocalPhone(raw)
        if (local.isEmpty()) return "—"
        val grouped = when {
            local.length == 11 && local.startsWith("09") ->
                "${local.substring(0, 4)} ${local.substring(4, 7)} ${local.substring(7, 11)}"
            local.length == 11 && local.startsWith("0") ->
                "${local.substring(0, 3)} ${local.substring(3, 7)} ${local.substring(7, 11)}"
            else -> local
        }
        return "\u2066$grouped\u2069"
    }

    /**
     * نرمال‌سازی نام حساب برای مقایسه‌ی امن فرستنده و گیرنده:
     * تبدیل ی و ک عربی به فارسی، حذف نیم‌فاصله و کاراکترهای جهت متن، یکسان‌سازی فاصله‌ها و حروف کوچک.
     */
    fun normalizeAccountName(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val sb = StringBuilder(raw.length)
        for (ch in raw) {
            when (ch) {
                '\u064A', '\u0649' -> sb.append('ی')
                '\u0643' -> sb.append('ک')
                '\u200C', '\u200E', '\u200F', '\u2066', '\u2067', '\u2068', '\u2069' -> {}
                else -> sb.append(ch)
            }
        }
        return sb.toString()
            .trim()
            .replace(Regex("\\s+"), " ")
            .lowercase()
    }

    /**
     * فیلتر دوم سمت اندروید برای پیام‌های چت:
     * - اگر حساب فعال نامشخص باشد اعلانی نمایش داده نمی‌شود.
     * - اگر فرستنده با حساب فعال برابر باشد هرگز اعلانی نمایش داده نمی‌شود.
     * - برای پیام مستقیم (dmTo غیرخالی)، فقط وقتی گیرنده حساب فعال باشد اعلان می‌شود.
     */
    fun shouldNotifyChat(
        chat: LiveChatEvent,
        activeAccountName: String?,
        activeEmail: String? = null,
    ): Boolean {
        val myName = normalizeAccountName(activeAccountName)
        val myEmail = normalizeAccountName(activeEmail)
        if (myName.isEmpty() && myEmail.isEmpty()) return false

        val sender = normalizeAccountName(chat.from)
        if (sender.isNotEmpty() && ((myName.isNotEmpty() && sender == myName) || (myEmail.isNotEmpty() && sender == myEmail))) {
            return false
        }

        if (chat.dmTo.isNotBlank()) {
            val target = normalizeAccountName(chat.dmTo)
            return target.isNotEmpty() && ((myName.isNotEmpty() && target == myName) || (myEmail.isNotEmpty() && target == myEmail))
        }
        return true
    }

    /** نمایش مبلغ با جداکننده هزارگان فارسی و پسوند «تومان». */
    fun formatTomanFa(amount: Long, includeUnit: Boolean = true): String {
        val safe = if (amount < 0L) 0L else amount
        val raw = safe.toString()
        val sb = StringBuilder(raw.length + raw.length / 3)
        for (i in raw.indices) {
            if (i > 0 && (raw.length - i) % 3 == 0) sb.append(',')
            sb.append(raw[i])
        }
        val formatted = toPersianDigits(sb.toString())
        return if (includeUnit) "$formatted تومان" else formatted
    }

    fun formatCountFa(value: Int): String = toPersianDigits(value.toString())

    fun tierLabelFa(tier: String?): String = when (tier) {
        "vip" -> "👑 ویژه"
        "repeat" -> "🔁 تکراری"
        "buyer" -> "🛍️ خریدار"
        "lead" -> "🎯 سرنخ"
        else -> "🆕 جدید"
    }

    fun orderStatusLabelFa(status: String?): String = when (status) {
        "pending" -> "در انتظار"
        "packing" -> "در حال آماده‌سازی"
        "shipped" -> "ارسال شده"
        "delivered" -> "تحویل شده"
        "cancelled" -> "لغو شده"
        else -> status.orEmpty().ifBlank { "ثبت شده" }
    }

    /** استخراج شماره تلفن از متن اعلان احتمالی PortSIP در حافظه بدون ذخیره یا لاگ متن. */
    fun extractPhoneFromText(text: String?): String? {
        if (text.isNullOrBlank()) return null
        val ascii = toAsciiDigits(text)
        val match = PHONE_CANDIDATE_REGEX.find(ascii) ?: return null
        val local = toLocalPhone(match.value)
        return if (local.length in 10..12) local else null
    }

    /** محاسبه تأخیر backoff نمایی از ۲ ثانیه تا حداکثر ۳۰ ثانیه. */
    fun nextBackoffMs(attempt: Int): Long {
        if (attempt <= 0) return BACKOFF_MIN_MS
        val shift = min(attempt, 4) // 2s, 4s, 8s, 16s, 32s -> capped 30s
        val candidate = BACKOFF_MIN_MS shl shift
        return min(candidate, BACKOFF_MAX_MS)
    }

    /**
     * همگام‌سازی شمارنده رویدادها با سرور.
     * اگر سرور ری‌استارت شده باشد و seq جدید از after کوچک‌تر باشد، به seq سرور برمی‌گردد.
     */
    fun syncAfterSeq(currentAfter: Long, serverSeq: Long): Long {
        if (serverSeq < currentAfter) return maxOf(0L, serverSeq)
        return serverSeq
    }

    /** بررسی اعتبار و HTTPS بودن آدرس پایه سرور (جلوگیری از HTTP ساده و آدرس‌های نامعتبر). */
    fun isValidBaseUrl(raw: String?): Boolean {
        val trimmed = normalizeBaseUrl(raw)
        if (trimmed.isEmpty()) return false
        return try {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase().orEmpty()
            val host = uri.host?.lowercase().orEmpty()
            scheme == "https" && host.isNotBlank() && uri.userInfo == null
        } catch (_: Exception) {
            false
        }
    }

    /** حذف اسلش پایانی و پسوند /api/v1 تا درخواست‌ها همیشه به {base}/api/v1/live/… بروند. */
    fun normalizeBaseUrl(raw: String?): String {
        var s = raw?.trim().orEmpty().trimEnd('/')
        if (s.endsWith("/api/v1", ignoreCase = true)) {
            s = s.substring(0, s.length - "/api/v1".length).trimEnd('/')
        }
        return s
    }

    /** اطمینان از اینکه آدرس کامل درخواست دقیقاً روی همان origin سرور پیکربندی‌شده است. */
    fun isSameOriginUrl(baseUrl: String, targetUrl: String): Boolean {
        return try {
            val b = URI(baseUrl)
            val t = URI(targetUrl)
            b.scheme.equals("https", ignoreCase = true) &&
                t.scheme.equals("https", ignoreCase = true) &&
                b.host.equals(t.host, ignoreCase = true) &&
                effectivePort(b) == effectivePort(t)
        } catch (_: Exception) {
            false
        }
    }

    private fun effectivePort(uri: URI): Int =
        if (uri.port != -1) uri.port else if (uri.scheme.equals("https", ignoreCase = true)) 443 else 80

    /**
     * نگاشت گزینه‌های فرم گزارش سریع به مقادیر مجاز سرور (LIVE_ALLOWED_RESULTS)
     * و افزودن محصول/مبلغ تقریبی به خلاصه وقتی نتیجه «سفارش ثبت شد» باشد.
     */
    fun mapResultToServer(
        option: LiveResultOption,
        product: String,
        approxAmountRaw: String,
        rawSummary: String,
    ): Pair<String, String> {
        val parts = mutableListOf<String>()
        val cleanSummary = rawSummary.trim()
        if (option.isReferred) {
            parts.add("[ارجاع داده شد]")
        }
        if (cleanSummary.isNotEmpty()) {
            parts.add(cleanSummary)
        }
        if (option.isOrder) {
            val cleanProd = product.trim()
            val amountDigits = normalizePhoneDigits(approxAmountRaw)
            val orderParts = mutableListOf<String>()
            if (cleanProd.isNotEmpty()) orderParts.add("محصول: $cleanProd")
            if (amountDigits.isNotEmpty()) {
                val parsed = amountDigits.toLongOrNull()
                if (parsed != null && parsed > 0L) {
                    orderParts.add("مبلغ تقریبی: ${formatTomanFa(parsed)}")
                }
            }
            if (orderParts.isNotEmpty()) {
                parts.add(orderParts.joinToString(" | "))
            }
        }
        val finalSummary = parts.joinToString(" — ").take(500)
        return option.serverValue to finalSummary
    }

    fun parseEventsJson(body: String): LiveEventsResponse {
        val root = JSONObject(body)
        val seq = root.optLong("seq", 0L).coerceAtLeast(0L)
        val itemsArr = root.optJSONArray("items") ?: JSONArray()
        val items = ArrayList<LiveEvent>(itemsArr.length())
        val chatItems = ArrayList<LiveChatEvent>()
        for (i in 0 until itemsArr.length()) {
            val obj = itemsArr.optJSONObject(i) ?: continue
            val type = obj.optString("type", "").lowercase()
            if (type == "chat") {
                val chatObj = obj.optJSONObject("chat") ?: continue
                chatItems.add(
                    LiveChatEvent(
                        id = chatObj.optString("id", "").take(64),
                        from = chatObj.optString("from", "").take(80),
                        dmTo = chatObj.optString("dmTo", "").take(80),
                        channelId = chatObj.optString("channelId", "").take(64),
                        preview = chatObj.optString("preview", "").take(80),
                    ),
                )
                continue
            }
            val callObj = obj.optJSONObject("call") ?: continue
            items.add(
                LiveEvent(
                    seq = obj.optLong("seq", 0L),
                    type = type,
                    call = parseCall(callObj),
                ),
            )
        }
        val activeArr = root.optJSONArray("active") ?: JSONArray()
        val active = ArrayList<LiveCall>(activeArr.length())
        for (i in 0 until activeArr.length()) {
            val callObj = activeArr.optJSONObject(i) ?: continue
            active.add(parseCall(callObj))
        }
        return LiveEventsResponse(seq = seq, items = items, active = active, chatItems = chatItems)
    }

    fun parseUnreportedJson(body: String): List<LiveUnreportedCall> {
        val root = JSONObject(body)
        val arr = root.optJSONArray("items") ?: JSONArray()
        val out = ArrayList<LiveUnreportedCall>(arr.length())
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val id = obj.optString("id", "").take(64)
            val phone = obj.optString("phone", "")
            if (id.isBlank() || phone.isBlank()) continue
            out.add(
                LiveUnreportedCall(
                    id = id,
                    phone = phone,
                    direction = obj.optString("direction", "inbound").lowercase(),
                    endedAt = obj.optLong("endedAt", 0L).coerceAtLeast(0L),
                    durationSec = obj.optInt("durationSec", 0).coerceAtLeast(0),
                ),
            )
        }
        return out
    }

    fun shouldNotifyUnreported(
        call: LiveUnreportedCall,
        nowMs: Long,
        notifiedIds: Set<String>,
        minAgeMs: Long = 180_000L,
    ): Boolean {
        if (call.id.isBlank() || notifiedIds.contains(call.id)) return false
        if (call.endedAt <= 0L) return false
        return (nowMs - call.endedAt) >= minAgeMs
    }

    private fun parseCall(obj: JSONObject): LiveCall {
        val phone = obj.optString("phone", "")
        val local = obj.optString("localPhone", "").ifBlank { toLocalPhone(phone) }
        return LiveCall(
            id = obj.optString("id", ""),
            phone = phone,
            localPhone = local,
            direction = obj.optString("direction", "").lowercase(),
            state = obj.optString("state", "").lowercase(),
            ext = obj.optString("ext", ""),
            operator = obj.optString("operator", ""),
            startedAt = obj.optLong("startedAt", 0L),
            updatedAt = obj.optLong("updatedAt", 0L),
            answeredAt = obj.optLong("answeredAt", 0L),
            endedAt = obj.optLong("endedAt", 0L),
            durationSec = obj.optInt("durationSec", 0).coerceAtLeast(0),
        )
    }

    fun parseLookupJson(body: String): LiveLookupResult {
        val root = JSONObject(body)
        val phone = root.optString("phone", "")
        val localPhone = root.optString("localPhone", "").ifBlank { toLocalPhone(phone) }
        val lastOrderObj = if (root.isNull("lastOrder")) null else root.optJSONObject("lastOrder")
        val lastOrder = lastOrderObj?.let {
            LiveLastOrder(
                date = it.optString("date", ""),
                product = it.optString("product", ""),
                status = it.optString("status", ""),
                amount = it.optLong("amount", 0L).coerceAtLeast(0L),
            )
        }
        val recentArr = root.optJSONArray("recentCalls") ?: JSONArray()
        val recent = ArrayList<LiveRecentCall>(recentArr.length())
        for (i in 0 until recentArr.length()) {
            val c = recentArr.optJSONObject(i) ?: continue
            recent.add(
                LiveRecentCall(
                    date = c.optString("date", ""),
                    time = c.optString("time", ""),
                    topic = c.optString("topic", ""),
                    result = c.optString("result", ""),
                    summary = c.optString("summary", ""),
                ),
            )
        }
        return LiveLookupResult(
            found = root.optBoolean("found", false),
            name = root.optString("name", ""),
            phone = phone,
            localPhone = localPhone,
            code = root.optString("code", ""),
            tier = root.optString("tier", "new").ifBlank { "new" },
            orderCount = root.optInt("orderCount", 0).coerceAtLeast(0),
            totalSpent = root.optLong("totalSpent", 0L).coerceAtLeast(0L),
            openOrders = root.optInt("openOrders", 0).coerceAtLeast(0),
            lastOrder = lastOrder,
            recentCalls = recent,
            lastNote = root.optString("lastNote", ""),
            restricted = false,
        )
    }

    fun buildReportJson(payload: LiveReportPayload): String {
        return JSONObject()
            .put("phone", normalizePhoneDigits(payload.phone))
            .put("name", payload.name.take(80))
            .put("topic", payload.topic.ifBlank { "پیگیری" }.take(60))
            .put("result", payload.result.take(40))
            .put("summary", payload.summary.take(500))
            .put("followUpDays", payload.followUpDays.coerceIn(0, 60))
            .put("direction", if (payload.direction == "outbound") "outbound" else "inbound")
            .put("durationSec", payload.durationSec.coerceIn(0, 36_000))
            .put("callId", payload.callId.take(64))
            .toString()
    }
}
