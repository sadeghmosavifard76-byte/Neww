package com.example.model

enum class MessageRole {
    USER,
    ASSISTANT
}

data class ChatMessage(
    val id: String,
    val role: MessageRole,
    val text: String,
    val isStreaming: Boolean = false,
    val followUpSuggestions: List<String> = emptyList()
)

enum class PromptCategory(val label: String) {
    ALL("همه موضوعات"),
    SHOES("کفش چرم"),
    BAGS("کیف چرم"),
    STYLING("ست کردن"),
    MATERIALS("جنس چرم و زیره"),
    CARE("نگهداری و اصالت")
}

data class QuickPrompt(
    val id: String,
    val label: String,
    val fullQuestion: String,
    val category: PromptCategory
)

data class LeatherGuideItem(
    val id: String,
    val title: String,
    val englishTag: String,
    val summary: String,
    val pros: List<String>,
    val bestFor: String,
    val careTip: String,
    val chatQuestion: String
)

data class SoleGuideItem(
    val id: String,
    val title: String,
    val englishTag: String,
    val summary: String,
    val comfortLevel: String,
    val rainSuitability: String,
    val bestFor: String,
    val chatQuestion: String
)

data class StylingRuleItem(
    val id: String,
    val title: String,
    val badge: String,
    val description: String,
    val colorPairing: String,
    val chatQuestion: String
)

data class ReadyFaqItem(
    val id: String,
    val categoryLabel: String,
    val question: String,
    val answer: String,
    val chatFollowUp: String
)

data class BuyingVerdict(
    val title: String,
    val customerProfileSummary: String,
    val recommendedCategory: String,
    val recommendedLeatherType: String,
    val leatherReasoning: String,
    val recommendedSoleType: String,
    val soleReasoning: String,
    val colorAndStylingGuide: String,
    val usageAndSeasonTips: String,
    val sizingAndFitAdvice: String,
    val careAndMaintenance: String,
    val whatToAvoid: String,
    val buyingChecklist: List<String>,
    val finalVerdictNote: String
) {
    fun toShareableText(): String = buildString {
        appendLine("✦ جمع‌بندی نهایی خرید چرم طبیعی (چرم‌یار) ✦")
        appendLine()
        appendLine("عنوان پیشنهاد: $title")
        appendLine("دسته پیشنهادی: $recommendedCategory")
        appendLine()
        appendLine("• خلاصه نیاز شما:")
        appendLine(customerProfileSummary)
        appendLine()
        appendLine("• جنس چرم پیشنهادی: $recommendedLeatherType")
        appendLine(leatherReasoning)
        appendLine()
        appendLine("• زیره کفش پیشنهادی: $recommendedSoleType")
        appendLine(soleReasoning)
        appendLine()
        appendLine("• راهنمای رنگ و ست کردن:")
        appendLine(colorAndStylingGuide)
        appendLine()
        appendLine("• کاربرد و فصل مناسب:")
        appendLine(usageAndSeasonTips)
        appendLine()
        appendLine("• نکات سایز و فرم:")
        appendLine(sizingAndFitAdvice)
        appendLine()
        appendLine("• نگهداری و مراقبت:")
        appendLine(careAndMaintenance)
        appendLine()
        appendLine("• نکاتی که هنگام خرید باید از آن پرهیز کنید:")
        appendLine(whatToAvoid)
        appendLine()
        appendLine("✓ چک‌لیست نهایی در فروشگاه:")
        buyingChecklist.forEachIndexed { index, item ->
            appendLine("${index + 1}. $item")
        }
        appendLine()
        appendLine("جمع‌بندی استاد چرم‌یار:")
        appendLine(finalVerdictNote)
    }
}

data class QuickWizardInput(
    val targetProduct: String = "ست کفش و کیف چرم",
    val styleProfile: String = "رسمی و اداری",
    val usageFrequency: String = "استفاده روزمره و پیاده‌روی زیاد",
    val climateSeason: String = "چهارفصل (مقاوم در برابر باران سبک)",
    val priority: String = "تعادل بین دوام بالا و راحتی",
    val extraNotes: String = ""
)

sealed interface VerdictUiState {
    data object Idle : VerdictUiState
    data object Loading : VerdictUiState
    data class Success(val verdict: BuyingVerdict) : VerdictUiState
    data class Error(val message: String) : VerdictUiState
}
