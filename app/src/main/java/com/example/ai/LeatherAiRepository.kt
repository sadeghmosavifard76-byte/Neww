package com.example.ai

import android.util.Log
import com.example.model.BuyingVerdict
import com.example.model.ChatMessage
import com.example.model.MessageRole
import com.example.model.QuickWizardInput
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.Content
import com.google.firebase.ai.type.QuotaExceededException
import com.google.firebase.ai.type.RequestTimeoutException
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.ServerException
import com.google.firebase.ai.type.ThinkingLevel
import com.google.firebase.ai.type.content
import com.google.firebase.ai.type.generationConfig
import com.google.firebase.ai.type.thinkingConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject

private const val TAG = "LeatherAiRepository"
private const val PRIMARY_MODEL_NAME = "gemini-4-hydrogen"
private const val FALLBACK_MODEL_NAME = "gemini-3.5-flash-lite"
private const val PRIMARY_TIMEOUT_MS = 25_000L
private const val FALLBACK_TIMEOUT_MS = 35_000L

private val TRANSIENT_HTTP_STATUS_REGEX = Regex("\\b(?:429|503|504)\\b")
private val NON_TRANSIENT_HTTP_STATUS_REGEX = Regex("\\b(?:400|401|403)\\b")
private val TRANSIENT_SERVER_ERROR_PHRASES = listOf(
    "unavailable",
    "overloaded",
    "high demand",
    "resource exhausted",
    "resource_exhausted",
    "quota",
    "rate limit",
    "too many requests",
    "deadline exceeded",
)

class LeatherAiRepository {

    private val consultantSystemInstruction: Content = content {
        text(
            """
            شما «استاد چرم‌یار» هستید؛ خبره‌ترین مشاور خرید و استایلیست تخصصی محصولات چرم طبیعی (کفش چرم، کیف چرم، کمربند و اکسسوری‌های چرمی) با تسلط کامل به صنعت چرم طبیعی، کفاشی اصیل، زیره‌سازی و مد و استایل.

            اصول پاسخ‌گویی شما:
            1. همیشه به زبان فارسی سلیس، محترمانه، دقیق، کاربردی و صمیمی پاسخ دهید.
            2. هیچ سوالی از مشتری نباید بدون پاسخ دقیق و شفاف بماند؛ درباره هر موضوعی که مشتری پرسید (کفش مردانه یا زنانه، کیف اداری/روزمره/مجلسی/کوله، جنس چرم مثل فول‌گرین، تاپ‌گرین، فلوتر، هورس، نوبوک، جیر، بزی، گاوی، آستر چرم، زیره کفش مثل چرم طبیعی، TPU، PU، ویبرام، لاستیک، EVA، نیولایت، نوع دوخت مثل گودیر ولت و بلیک، نحوه ست کردن با لباس و رنگ‌ها، انتخاب سایز، فصل و باران، تشخیص اصالت، نگهداری و واکس، بودجه و مقایسه مدل‌ها) پاسخ جامع، شفاف و ساختارمند بدهید.
            3. پاسخ را با بخش‌بندی خوانا (تیترهای کوتاه یا بولت‌پوینت) بنویسید تا روی موبایل راحت خوانده شود و از زیاده‌گویی بی‌ربط پرهیز کنید.
            4. برای شخصی‌سازی بهتر، در پایان پاسخ حداکثر ۱ تا ۲ سوال کوتاه و هوشمند بپرسید تا نیاز مشتری دقیق‌تر مشخص شود (مثلاً فصل استفاده، رنگ لباس‌های اصلی یا اولویت راحتی/رسمیت)، و یادآوری کنید هر زمان خواست می‌تواند دکمه «دریافت جمع‌بندی نهایی خرید» را بزند.
            5. از نمادهای مارک‌داون پیچیده مثل جداول یا کدبلاک استفاده نکنید؛ از خطوط مرتب و علامت‌های ساده مانند • استفاده کنید.
            """.trimIndent()
        )
    }

    private val verdictSystemInstruction: Content = content {
        text(
            """
            شما «استاد چرم‌یار» هستید. بر اساس اطلاعات و گفتگوی مشتری، یک جمع‌بندی نهایی جامع، کاربردی و کاملاً شخصی‌سازی‌شده برای خرید محصولات چرم طبیعی (کفش و/یا کیف چرم طبیعی) به زبان فارسی سلیس در قالب JSON دقیق تولید کنید.
            همه فیلدها باید دقیق، عملی، بدون کلی‌گویی و قابل استفاده مستقیم هنگام خرید در فروشگاه چرم باشند.
            """.trimIndent()
        )
    }

    private val verdictSchema: Schema = Schema.obj(
        properties = mapOf(
            "title" to Schema.string(description = "عنوان جذاب و شخصی‌سازی‌شده برای جمع‌بندی خرید مشتری"),
            "customerProfileSummary" to Schema.string(description = "خلاصه کوتاه از نیاز، استایل و شرایط استفاده مشتری"),
            "recommendedCategory" to Schema.string(description = "مدل و دسته پیشنهادی کفش و/یا کیف چرم"),
            "recommendedLeatherType" to Schema.string(description = "بهترین نوع چرم طبیعی پیشنهادی (مثلاً فول‌گرین گاوی، فلوتر، هورس، نوبوک)"),
            "leatherReasoning" to Schema.string(description = "دلیل علمی و کاربردی انتخاب این نوع چرم برای مشتری"),
            "recommendedSoleType" to Schema.string(description = "بهترین نوع زیره کفش پیشنهادی (مثلاً TPU، ویبرام، زیره چرم با نیم‌زیره، PU)"),
            "soleReasoning" to Schema.string(description = "دلیل انتخاب این زیره با توجه به راحتی، پیاده‌روی و شرایط آب‌وهوا"),
            "colorAndStylingGuide" to Schema.string(description = "راهنمای کامل انتخاب رنگ و نحوه ست کردن کفش، کیف، کمربند و لباس‌ها"),
            "usageAndSeasonTips" to Schema.string(description = "نکات کاربردی متناسب با فصل، موقعیت و مدت زمان استفاده"),
            "sizingAndFitAdvice" to Schema.string(description = "توصیه‌های دقیق سایزگیری، قالب و فرم کفش یا ابعاد و بند کیف"),
            "careAndMaintenance" to Schema.string(description = "برنامه نگهداری، واکس یا کرم مناسب و نکات افزایش طول عمر"),
            "whatToAvoid" to Schema.string(description = "اشتباهات رایجی که مشتری باید هنگام خرید از آن‌ها پرهیز کند"),
            "buyingChecklist" to Schema.array(
                items = Schema.string(),
                description = "۵ تا ۶ مورد چک‌لیست کوتاه و عملی برای بررسی داخل فروشگاه قبل از پرداخت"
            ),
            "finalVerdictNote" to Schema.string(description = "جمع‌بندی نهایی و توصیه قطعی استاد چرم‌یار برای بهترین خرید")
        )
    )

    private fun createChatModel(modelName: String, level: ThinkingLevel): GenerativeModel =
        Firebase.ai.generativeModel(
            modelName = modelName,
            systemInstruction = consultantSystemInstruction,
            generationConfig = generationConfig {
                thinkingConfig = thinkingConfig {
                    thinkingLevel = level
                }
            }
        )

    private fun createVerdictModel(modelName: String, level: ThinkingLevel): GenerativeModel =
        Firebase.ai.generativeModel(
            modelName = modelName,
            systemInstruction = verdictSystemInstruction,
            generationConfig = generationConfig {
                responseMimeType = "application/json"
                responseSchema = verdictSchema
                maxOutputTokens = 4096
                thinkingConfig = thinkingConfig {
                    thinkingLevel = level
                }
            }
        )

    private val primaryChatModel: GenerativeModel by lazy {
        createChatModel(PRIMARY_MODEL_NAME, ThinkingLevel.LOW)
    }

    private val fallbackChatModel: GenerativeModel by lazy {
        createChatModel(FALLBACK_MODEL_NAME, ThinkingLevel.MINIMAL)
    }

    private val primaryVerdictModel: GenerativeModel by lazy {
        createVerdictModel(PRIMARY_MODEL_NAME, ThinkingLevel.LOW)
    }

    private val fallbackVerdictModel: GenerativeModel by lazy {
        createVerdictModel(FALLBACK_MODEL_NAME, ThinkingLevel.MINIMAL)
    }

    private fun isTransientAiFailure(e: Exception): Boolean {
        if (e is RequestTimeoutException || e is QuotaExceededException) {
            return true
        }
        if (e is ServerException) {
            val message = e.message.orEmpty().lowercase()
            if ("app check" in message || NON_TRANSIENT_HTTP_STATUS_REGEX.containsMatchIn(message)) {
                return false
            }
            return TRANSIENT_HTTP_STATUS_REGEX.containsMatchIn(message) ||
                TRANSIENT_SERVER_ERROR_PHRASES.any { phrase -> phrase in message }
        }
        return false
    }

    private suspend fun <T> runWithFallback(
        primary: GenerativeModel,
        fallback: GenerativeModel,
        block: suspend (GenerativeModel) -> T
    ): T {
        try {
            return withTimeout(PRIMARY_TIMEOUT_MS) { block(primary) }
        } catch (e: TimeoutCancellationException) {
            currentCoroutineContext().ensureActive()
            Log.w(TAG, "Primary model timed out after ${PRIMARY_TIMEOUT_MS}ms; falling back", e)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!isTransientAiFailure(e)) {
                throw e
            }
            Log.w(TAG, "Primary model hit transient error; falling back", e)
        }
        return withTimeout(FALLBACK_TIMEOUT_MS) { block(fallback) }
    }

    suspend fun sendChatMessageStreaming(
        priorHistory: List<ChatMessage>,
        userMessage: String,
        onPartialText: (String) -> Unit
    ): String {
        val sdkHistory = priorHistory
            .filter { it.text.isNotBlank() && !it.isStreaming }
            .map { msg ->
                val role = if (msg.role == MessageRole.USER) "user" else "model"
                content(role) { text(msg.text) }
            }

        return runWithFallback(
            primary = primaryChatModel,
            fallback = fallbackChatModel
        ) { model ->
            val chat = model.startChat(history = sdkHistory)
            val accumulated = StringBuilder()
            chat.sendMessageStream(userMessage).collect { chunk ->
                val delta = chunk.text
                if (!delta.isNullOrEmpty()) {
                    accumulated.append(delta)
                    onPartialText(accumulated.toString())
                }
            }
            accumulated.toString()
        }
    }

    suspend fun generateBuyingVerdictFromChat(messages: List<ChatMessage>): BuyingVerdict {
        val transcript = messages
            .filter { it.text.isNotBlank() && !it.isStreaming }
            .joinToString("\n\n") { msg ->
                val speaker = if (msg.role == MessageRole.USER) "مشتری" else "مشاور چرم‌یار"
                "$speaker: ${msg.text}"
            }

        val prompt = """
            بر اساس گفتگوی زیر بین مشتری و مشاور چرم‌یار، یک جمع‌بندی نهایی دقیق و شخصی‌سازی‌شده برای خرید بهترین محصول چرم طبیعی ارائه بده.
            اگر مشتری در گفتگو فقط درباره کیف صحبت کرده، در بخش زیره کفش توضیح بده اگر قصد ست کردن کفش هم دارد چه زیره‌ای مناسب است (و بالعکس).

            متن گفتگو:
            $transcript
        """.trimIndent()

        return runVerdictRequest(prompt)
    }

    suspend fun generateBuyingVerdictFromWizard(input: QuickWizardInput): BuyingVerdict {
        val prompt = """
            مشتری مشخصات زیر را برای خرید شخصی محصول چرم طبیعی انتخاب کرده است. بر اساس این مشخصات یک جمع‌بندی نهایی کامل، کاربردی و شخصی‌سازی‌شده بساز:
            - محصول مدنظر: ${input.targetProduct}
            - استایل و پوشش غالب: ${input.styleProfile}
            - میزان و نوع کاربرد: ${input.usageFrequency}
            - فصل و شرایط آب‌وهوا: ${input.climateSeason}
            - اولویت اصلی خرید: ${input.priority}
            - توضیحات تکمیلی مشتری: ${input.extraNotes.ifBlank { "ذکر نشده" }}
        """.trimIndent()

        return runVerdictRequest(prompt)
    }

    private suspend fun runVerdictRequest(prompt: String): BuyingVerdict {
        val jsonString = runWithFallback(
            primary = primaryVerdictModel,
            fallback = fallbackVerdictModel
        ) { model ->
            val buffer = StringBuilder()
            model.generateContentStream(prompt).collect { chunk ->
                val delta = chunk.text
                if (!delta.isNullOrEmpty()) {
                    buffer.append(delta)
                }
            }
            buffer.toString()
        }

        if (jsonString.isBlank()) {
            throw IllegalStateException("مدل پاسخی برای جمع‌بندی ارسال نکرد.")
        }

        return parseVerdictJson(jsonString)
    }

    private fun parseVerdictJson(jsonString: String): BuyingVerdict {
        val json = JSONObject(jsonString)
        val checklistArray = json.optJSONArray("buyingChecklist") ?: JSONArray()
        val checklist = (0 until checklistArray.length()).mapNotNull { idx ->
            checklistArray.optString(idx).takeIf { it.isNotBlank() }
        }
        return BuyingVerdict(
            title = json.getString("title"),
            customerProfileSummary = json.getString("customerProfileSummary"),
            recommendedCategory = json.getString("recommendedCategory"),
            recommendedLeatherType = json.getString("recommendedLeatherType"),
            leatherReasoning = json.getString("leatherReasoning"),
            recommendedSoleType = json.getString("recommendedSoleType"),
            soleReasoning = json.getString("soleReasoning"),
            colorAndStylingGuide = json.getString("colorAndStylingGuide"),
            usageAndSeasonTips = json.getString("usageAndSeasonTips"),
            sizingAndFitAdvice = json.getString("sizingAndFitAdvice"),
            careAndMaintenance = json.getString("careAndMaintenance"),
            whatToAvoid = json.getString("whatToAvoid"),
            buyingChecklist = checklist,
            finalVerdictNote = json.getString("finalVerdictNote")
        )
    }
}
