package com.example.ui

import android.content.Context
import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import com.example.ai.LeatherAiRepository
import com.example.data.LeatherKnowledgeBase
import com.example.data.SummaryStorage
import com.example.model.ChatMessage
import com.example.model.MessageRole
import com.example.model.PromptCategory
import com.example.model.QuickWizardInput
import com.example.model.VerdictUiState
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.launch

private const val TAG = "CharmYarViewModel"

class CharmYarViewModel(
    private val aiRepository: LeatherAiRepository,
    private val summaryStorage: SummaryStorage
) : ViewModel() {

    private val _messages = MutableStateFlow(initialMessages())
    val messages: StateFlow<List<ChatMessage>> = _messages.asStateFlow()

    private val _isSending = MutableStateFlow(false)
    val isSending: StateFlow<Boolean> = _isSending.asStateFlow()

    private val _chatError = MutableStateFlow<String?>(null)
    val chatError: StateFlow<String?> = _chatError.asStateFlow()

    private val _selectedCategory = MutableStateFlow(PromptCategory.ALL)
    val selectedCategory: StateFlow<PromptCategory> = _selectedCategory.asStateFlow()

    private val _verdictState = MutableStateFlow<VerdictUiState>(VerdictUiState.Idle)
    val verdictState: StateFlow<VerdictUiState> = _verdictState.asStateFlow()

    private val _wizardInput = MutableStateFlow(QuickWizardInput())
    val wizardInput: StateFlow<QuickWizardInput> = _wizardInput.asStateFlow()

    private var lastFailedUserPrompt: String? = null

    init {
        viewModelScope.launch {
            val saved = summaryStorage.savedVerdictFlow.firstOrNull()
            if (saved != null && _verdictState.value is VerdictUiState.Idle) {
                _verdictState.value = VerdictUiState.Success(saved)
            }
        }
    }

    private fun initialMessages(): List<ChatMessage> = listOf(
        ChatMessage(
            id = "welcome_msg",
            role = MessageRole.ASSISTANT,
            text = LeatherKnowledgeBase.welcomeMessage,
            followUpSuggestions = listOf(
                "کفش چرم اداری راحت می‌خواهم",
                "راهنمای خرید کیف چرم لپ‌تاپ",
                "چطور کفش و کیفم را با لباسم ست کنم؟"
            )
        )
    )

    fun hasUserConversation(): Boolean =
        _messages.value.any { it.role == MessageRole.USER }

    fun selectPromptCategory(category: PromptCategory) {
        _selectedCategory.value = category
    }

    fun updateWizardInput(transform: (QuickWizardInput) -> QuickWizardInput) {
        _wizardInput.value = transform(_wizardInput.value)
    }

    fun sendMessage(rawText: String) {
        val trimmed = rawText.trim()
        if (trimmed.isEmpty() || _isSending.value) return

        val historyBeforeTurn = _messages.value.filter { it.id != "welcome_msg" }
        val userMessage = ChatMessage(
            id = UUID.randomUUID().toString(),
            role = MessageRole.USER,
            text = trimmed
        )
        val assistantId = UUID.randomUUID().toString()
        val placeholderAssistant = ChatMessage(
            id = assistantId,
            role = MessageRole.ASSISTANT,
            text = "",
            isStreaming = true
        )

        _chatError.value = null
        lastFailedUserPrompt = null
        _isSending.value = true
        _messages.value = _messages.value + userMessage + placeholderAssistant

        viewModelScope.launch {
            try {
                val fullReply = aiRepository.sendChatMessageStreaming(
                    priorHistory = historyBeforeTurn,
                    userMessage = trimmed
                ) { partial ->
                    updateAssistantMessage(assistantId, partial, isStreaming = true)
                }

                if (fullReply.isNotBlank()) {
                    updateAssistantMessage(
                        id = assistantId,
                        text = fullReply,
                        isStreaming = false,
                        suggestions = computeContextualFollowUps(trimmed, fullReply)
                    )
                } else {
                    removeMessage(assistantId)
                    lastFailedUserPrompt = trimmed
                    _chatError.value = "پاسخی از مشاور هوشمند دریافت نشد. لطفاً دوباره تلاش کنید."
                }
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "Chat streaming timed out", e)
                removeMessage(assistantId)
                lastFailedUserPrompt = trimmed
                _chatError.value = "زمان پاسخ‌گویی به پایان رسید. اتصال اینترنت را بررسی کرده و دوباره تلاش کنید."
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Chat streaming failed", e)
                removeMessage(assistantId)
                lastFailedUserPrompt = trimmed
                _chatError.value = formatAiErrorMessage(
                    e = e,
                    fallback = "خطا در ارتباط با مشاور هوشمند چرم‌یار. لطفاً مجدداً تلاش کنید."
                )
            } finally {
                _isSending.value = false
            }
        }
    }

    fun retryLastMessage() {
        val retryPrompt = lastFailedUserPrompt ?: return
        // Remove the failed duplicate user message so we don't duplicate it in UI
        val current = _messages.value
        if (current.lastOrNull()?.role == MessageRole.USER && current.last().text == retryPrompt) {
            _messages.value = current.dropLast(1)
        }
        sendMessage(retryPrompt)
    }

    fun resetChat() {
        if (_isSending.value) return
        _chatError.value = null
        lastFailedUserPrompt = null
        _messages.value = initialMessages()
    }

    fun generateVerdictFromChat() {
        if (_verdictState.value is VerdictUiState.Loading) return
        val conversation = _messages.value.filter { it.id != "welcome_msg" && !it.isStreaming }
        if (conversation.isEmpty()) {
            generateVerdictFromWizard()
            return
        }

        _verdictState.value = VerdictUiState.Loading
        viewModelScope.launch {
            try {
                val verdict = aiRepository.generateBuyingVerdictFromChat(conversation)
                summaryStorage.saveVerdict(verdict)
                _verdictState.value = VerdictUiState.Success(verdict)
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "Verdict generation from chat timed out", e)
                _verdictState.value = VerdictUiState.Error(
                    "ساخت جمع‌بندی نهایی زمان‌بر شد. لطفاً دوباره تلاش کنید."
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Verdict generation from chat failed", e)
                _verdictState.value = VerdictUiState.Error(
                    formatAiErrorMessage(e, "خطا در ساخت جمع‌بندی نهایی خرید.")
                )
            }
        }
    }

    fun generateVerdictFromWizard() {
        if (_verdictState.value is VerdictUiState.Loading) return
        val input = _wizardInput.value

        _verdictState.value = VerdictUiState.Loading
        viewModelScope.launch {
            try {
                val verdict = aiRepository.generateBuyingVerdictFromWizard(input)
                summaryStorage.saveVerdict(verdict)
                _verdictState.value = VerdictUiState.Success(verdict)
            } catch (e: TimeoutCancellationException) {
                Log.e(TAG, "Verdict generation from wizard timed out", e)
                _verdictState.value = VerdictUiState.Error(
                    "ساخت جمع‌بندی نهایی زمان‌بر شد. لطفاً دوباره تلاش کنید."
                )
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.e(TAG, "Verdict generation from wizard failed", e)
                _verdictState.value = VerdictUiState.Error(
                    formatAiErrorMessage(e, "خطا در ساخت جمع‌بندی نهایی خرید.")
                )
            }
        }
    }

    private fun formatAiErrorMessage(e: Exception, fallback: String): String {
        val raw = e.localizedMessage.orEmpty()
        if (raw.contains("Default FirebaseApp is not initialized", ignoreCase = true)) {
            return "فایل تنظیمات Firebase (google-services.json) هنگام ساخت این APK در پروژه نبوده است. لطفاً در تنظیمات گیت‌هاب، سکرت GOOGLE_SERVICES_JSON را اضافه کرده و دوباره APK بسازید یا APK را مستقیم از AI Studio دریافت کنید.\n\n($raw)"
        }
        return raw.ifBlank { fallback }
    }

    fun openWizardForm() {
        _verdictState.value = VerdictUiState.Idle
    }

    private fun updateAssistantMessage(
        id: String,
        text: String,
        isStreaming: Boolean,
        suggestions: List<String> = emptyList()
    ) {
        _messages.value = _messages.value.map { msg ->
            if (msg.id == id) {
                msg.copy(
                    text = text,
                    isStreaming = isStreaming,
                    followUpSuggestions = suggestions
                )
            } else {
                msg
            }
        }
    }

    private fun removeMessage(id: String) {
        _messages.value = _messages.value.filterNot { it.id == id }
    }

    private fun computeContextualFollowUps(question: String, reply: String): List<String> {
        val combined = "$question $reply"
        return when {
            "کیف" in combined && "کفش" !in combined -> listOf(
                "چه رنگ کفشی با این کیف ست کنم؟",
                "چطور از دفرمه شدن کیف جلوگیری کنم؟",
                "یراق و آستر استاندارد کیف چرم چیست؟"
            )
            "زیره" in combined || "باران" in combined -> listOf(
                "چه جنس چرمی با این زیره هماهنگ‌تر است؟",
                "مراقبت از کفش چرم در باران چطور است؟",
                "روش دوخت گودیر ولت بهتر است یا بلیک؟"
            )
            "ست" in combined || "رنگ" in combined || "کت" in combined -> listOf(
                "چه کمربند و بند ساعتی با این ست بخرم؟",
                "کدام نوع چرم برای این استایل شیک‌تر است؟",
                "اگر یک رنگ همه‌کاره بخواهم کدام است؟"
            )
            else -> listOf(
                "کدام زیره برای پیاده‌روی طولانی راحت‌تر است؟",
                "چطور چرم اصل را در فروشگاه تشخیص دهم؟",
                "این انتخاب را با چه رنگ لباس و کیفی ست کنم؟"
            )
        }
    }

    companion object {
        fun provideFactory(context: Context): ViewModelProvider.Factory =
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    return CharmYarViewModel(
                        aiRepository = LeatherAiRepository(),
                        summaryStorage = SummaryStorage(context.applicationContext)
                    ) as T
                }
            }
    }
}
