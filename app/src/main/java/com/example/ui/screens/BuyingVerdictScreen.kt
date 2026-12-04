package com.example.ui.screens

import android.content.Intent
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.EditNote
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Palette
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Share
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material.icons.filled.Straighten
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material.icons.filled.WbSunny
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.model.BuyingVerdict
import com.example.model.QuickWizardInput
import com.example.model.VerdictUiState

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BuyingVerdictScreen(
    verdictState: VerdictUiState,
    wizardInput: QuickWizardInput,
    hasChatConversation: Boolean,
    onUpdateWizard: ((QuickWizardInput) -> QuickWizardInput) -> Unit,
    onGenerateFromWizard: () -> Unit,
    onGenerateFromChat: () -> Unit,
    onEditPreferences: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
    ) {
        TopAppBar(
            title = {
                Column {
                    Text(
                        text = stringResource(R.string.verdict_title),
                        style = MaterialTheme.typography.titleLarge
                    )
                    Text(
                        text = stringResource(R.string.verdict_subtitle),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            },
            actions = {
                if (verdictState is VerdictUiState.Success) {
                    IconButton(
                        onClick = onEditPreferences,
                        modifier = Modifier.testTag("edit_verdict_preferences_button")
                    ) {
                        Icon(
                            imageVector = Icons.Filled.EditNote,
                            contentDescription = "تنظیم مجدد مشخصات خرید"
                        )
                    }
                }
            },
            colors = TopAppBarDefaults.topAppBarColors(
                containerColor = MaterialTheme.colorScheme.surface
            )
        )

        when (verdictState) {
            is VerdictUiState.Loading -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(24.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(16.dp)
                    ) {
                        CircularProgressIndicator(
                            color = MaterialTheme.colorScheme.primary,
                            strokeWidth = 3.5.dp
                        )
                        Text(
                            text = stringResource(R.string.verdict_loading),
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        Text(
                            text = "بررسی نوع چرم، زیره مناسب، هارمونی رنگ‌ها و چک‌لیست فروشگاه…",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }

            is VerdictUiState.Error -> {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .padding(24.dp),
                    contentAlignment = Alignment.Center
                ) {
                    Card(
                        shape = MaterialTheme.shapes.large,
                        colors = CardDefaults.cardColors(
                            containerColor = MaterialTheme.colorScheme.errorContainer
                        ),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Filled.ErrorOutline,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.size(36.dp)
                            )
                            Text(
                                text = verdictState.message,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onErrorContainer
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                Button(
                                    onClick = if (hasChatConversation) onGenerateFromChat else onGenerateFromWizard,
                                    modifier = Modifier
                                        .heightIn(min = 48.dp)
                                        .testTag("verdict_retry_button")
                                ) {
                                    Icon(Icons.Filled.Refresh, contentDescription = null)
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = stringResource(R.string.chat_retry))
                                }
                                OutlinedButton(
                                    onClick = onEditPreferences,
                                    modifier = Modifier.heightIn(min = 48.dp)
                                ) {
                                    Text("تغییر انتخاب‌ها")
                                }
                            }
                        }
                    }
                }
            }

            is VerdictUiState.Idle -> {
                VerdictWizardForm(
                    input = wizardInput,
                    hasChatConversation = hasChatConversation,
                    onUpdateWizard = onUpdateWizard,
                    onGenerateFromWizard = onGenerateFromWizard,
                    onGenerateFromChat = onGenerateFromChat,
                    modifier = Modifier.weight(1f)
                )
            }

            is VerdictUiState.Success -> {
                VerdictReportView(
                    verdict = verdictState.verdict,
                    hasChatConversation = hasChatConversation,
                    onRefreshFromChat = onGenerateFromChat,
                    onOpenWizard = onEditPreferences,
                    onCopy = {
                        clipboard.setText(AnnotatedString(verdictState.verdict.toShareableText()))
                        Toast.makeText(
                            context,
                            context.getString(R.string.verdict_copied_toast),
                            Toast.LENGTH_SHORT
                        ).show()
                    },
                    onShare = {
                        val shareIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(Intent.EXTRA_SUBJECT, verdictState.verdict.title)
                            putExtra(Intent.EXTRA_TEXT, verdictState.verdict.toShareableText())
                        }
                        context.startActivity(
                            Intent.createChooser(shareIntent, "اشتراک‌گذاری جمع‌بندی خرید چرم‌یار")
                        )
                    },
                    modifier = Modifier.weight(1f)
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun VerdictWizardForm(
    input: QuickWizardInput,
    hasChatConversation: Boolean,
    onUpdateWizard: ((QuickWizardInput) -> QuickWizardInput) -> Unit,
    onGenerateFromWizard: () -> Unit,
    onGenerateFromChat: () -> Unit,
    modifier: Modifier = Modifier
) {
    val productOptions = listOf(
        "کفش چرم طبیعی",
        "کیف چرم طبیعی",
        "ست کفش و کیف چرم",
        "نیم‌بوت یا بوت چرم"
    )
    val styleOptions = listOf(
        "رسمی و اداری",
        "نیمه‌رسمی (اسمارت‌کژوال)",
        "روزمره و راحت",
        "مجلسی و خاص"
    )
    val usageOptions = listOf(
        "استفاده روزمره و پیاده‌روی زیاد",
        "محیط اداری و جلسات",
        "مهمانی و موقعیت‌های ویژه",
        "دانشگاه، سفر و حمل لپ‌تاپ"
    )
    val climateOptions = listOf(
        "چهارفصل (مقاوم در برابر باران سبک)",
        "بهار و تابستان (خنک و تنفس‌پذیر)",
        "پاییز و زمستان (بارانی و سرد)"
    )
    val priorityOptions = listOf(
        "تعادل بین دوام بالا و راحتی",
        "حداکثر راحتی و سلامت پا/کمر",
        "شیک‌پوشی رسمی و ظاهر لوکس",
        "کمترین خط‌وخش و نگهداری آسان"
    )

    LazyColumn(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        if (hasChatConversation) {
            item(key = "chat_sync_card") {
                Card(
                    shape = MaterialTheme.shapes.large,
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer
                    ),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = "جمع‌بندی مستقیم از گفتگوی چت شما",
                            style = MaterialTheme.typography.titleMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                        Text(
                            text = "چون قبلاً با استاد چرم‌یار گفتگو کرده‌اید، می‌توانید مستقیم بر اساس صحبت‌هایتان نسخه نهایی خرید را بگیرید.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.85f)
                        )
                        Button(
                            onClick = onGenerateFromChat,
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .testTag("verdict_from_chat_button")
                        ) {
                            Icon(Icons.Filled.AutoAwesome, contentDescription = null)
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(text = stringResource(R.string.verdict_from_chat_btn))
                        }
                    }
                }
            }
        }

        item(key = "wizard_intro") {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = stringResource(R.string.verdict_wizard_title),
                    style = MaterialTheme.typography.titleLarge,
                    color = MaterialTheme.colorScheme.onBackground
                )
                Text(
                    text = stringResource(R.string.verdict_wizard_desc),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }

        item(key = "step_product") {
            WizardChipGroup(
                stepNumber = "۱",
                title = "قصد خرید چه محصولی دارید؟",
                options = productOptions,
                selected = input.targetProduct,
                onSelect = { sel -> onUpdateWizard { it.copy(targetProduct = sel) } }
            )
        }

        item(key = "step_style") {
            WizardChipGroup(
                stepNumber = "۲",
                title = "استایل پوشش اصلی شما چیست؟",
                options = styleOptions,
                selected = input.styleProfile,
                onSelect = { sel -> onUpdateWizard { it.copy(styleProfile = sel) } }
            )
        }

        item(key = "step_usage") {
            WizardChipGroup(
                stepNumber = "۳",
                title = "کاربرد اصلی و میزان استفاده؟",
                options = usageOptions,
                selected = input.usageFrequency,
                onSelect = { sel -> onUpdateWizard { it.copy(usageFrequency = sel) } }
            )
        }

        item(key = "step_climate") {
            WizardChipGroup(
                stepNumber = "۴",
                title = "فصل و شرایط آب‌وهوایی استفاده؟",
                options = climateOptions,
                selected = input.climateSeason,
                onSelect = { sel -> onUpdateWizard { it.copy(climateSeason = sel) } }
            )
        }

        item(key = "step_priority") {
            WizardChipGroup(
                stepNumber = "۵",
                title = "مهم‌ترین اولویت شما در خرید؟",
                options = priorityOptions,
                selected = input.priority,
                onSelect = { sel -> onUpdateWizard { it.copy(priority = sel) } }
            )
        }

        item(key = "step_notes") {
            OutlinedTextField(
                value = input.extraNotes,
                onValueChange = { note -> onUpdateWizard { it.copy(extraNotes = note) } },
                label = { Text("توضیحات دلخواه (رنگ لباس‌ها، پنجه پهن، بودجه، مردانه/زنانه…)") },
                shape = MaterialTheme.shapes.medium,
                minLines = 2,
                maxLines = 4,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("wizard_notes_input")
            )
        }

        item(key = "wizard_submit") {
            Button(
                onClick = onGenerateFromWizard,
                shape = MaterialTheme.shapes.medium,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 54.dp)
                    .testTag("wizard_generate_verdict_button")
            ) {
                Icon(Icons.Filled.Verified, contentDescription = null)
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    text = stringResource(R.string.verdict_generate_btn),
                    style = MaterialTheme.typography.titleSmall
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WizardChipGroup(
    stepNumber: String,
    title: String,
    options: List<String>,
    selected: String,
    onSelect: (String) -> Unit
) {
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.size(26.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = stepNumber,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.Bold,
                            color = MaterialTheme.colorScheme.onPrimaryContainer
                        )
                    }
                }
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall,
                    color = MaterialTheme.colorScheme.onSurface
                )
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                options.forEach { option ->
                    FilterChip(
                        selected = selected == option,
                        onClick = { onSelect(option) },
                        label = {
                            Text(
                                text = option,
                                style = MaterialTheme.typography.bodySmall
                            )
                        },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = MaterialTheme.colorScheme.primary,
                            selectedLabelColor = MaterialTheme.colorScheme.onPrimary
                        )
                    )
                }
            }
        }
    }
}

@Composable
private fun VerdictReportView(
    verdict: BuyingVerdict,
    hasChatConversation: Boolean,
    onRefreshFromChat: () -> Unit,
    onOpenWizard: () -> Unit,
    onCopy: () -> Unit,
    onShare: () -> Unit,
    modifier: Modifier = Modifier
) {
    LazyColumn(
        modifier = modifier.fillMaxWidth(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item(key = "verdict_header") {
            Card(
                shape = MaterialTheme.shapes.large,
                modifier = Modifier.fillMaxWidth()
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(172.dp)
                ) {
                    Image(
                        painter = painterResource(id = R.drawable.img_hero_atelier_1796333142367),
                        contentDescription = verdict.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    colors = listOf(Color(0x55190E08), Color(0xE81A100B))
                                )
                            )
                    )
                    Column(
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Surface(
                            shape = RoundedCornerShape(8.dp),
                            color = Color(0xFFE9C07B)
                        ) {
                            Text(
                                text = verdict.recommendedCategory,
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = Color(0xFF2B1808),
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                            )
                        }
                        Text(
                            text = verdict.title,
                            style = MaterialTheme.typography.titleLarge,
                            color = Color(0xFFFFF8F0)
                        )
                        Text(
                            text = verdict.customerProfileSummary,
                            style = MaterialTheme.typography.bodySmall,
                            color = Color(0xFFEDDCD0)
                        )
                    }
                }
            }
        }

        item(key = "action_row") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Button(
                    onClick = onShare,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("verdict_share_button")
                ) {
                    Icon(Icons.Filled.Share, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(text = stringResource(R.string.verdict_share_btn))
                }
                OutlinedButton(
                    onClick = onCopy,
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = 48.dp)
                        .testTag("verdict_copy_button")
                ) {
                    Icon(Icons.Filled.ContentCopy, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(text = stringResource(R.string.verdict_copy_btn))
                }
            }
        }

        item(key = "leather_and_sole") {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                VerdictSectionCard(
                    icon = Icons.Filled.Verified,
                    title = "جنس چرم پیشنهادی: ${verdict.recommendedLeatherType}",
                    body = verdict.leatherReasoning,
                    highlighted = true
                )
                VerdictSectionCard(
                    icon = Icons.Filled.Shield,
                    title = "زیره کفش پیشنهادی: ${verdict.recommendedSoleType}",
                    body = verdict.soleReasoning,
                    highlighted = true
                )
            }
        }

        item(key = "styling_section") {
            VerdictSectionCard(
                icon = Icons.Filled.Palette,
                title = "راهنمای رنگ و ست کردن استایل",
                body = verdict.colorAndStylingGuide
            )
        }

        item(key = "usage_and_fit") {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                VerdictSectionCard(
                    icon = Icons.Filled.WbSunny,
                    title = "کاربرد و شرایط فصلی",
                    body = verdict.usageAndSeasonTips
                )
                VerdictSectionCard(
                    icon = Icons.Filled.Straighten,
                    title = "نکات سایزگیری، قالب و ارگونومی",
                    body = verdict.sizingAndFitAdvice
                )
            }
        }

        item(key = "care_and_avoid") {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                VerdictSectionCard(
                    icon = Icons.Filled.AutoAwesome,
                    title = "برنامه نگهداری و افزایش طول عمر",
                    body = verdict.careAndMaintenance
                )
                VerdictSectionCard(
                    icon = Icons.Filled.WarningAmber,
                    title = "از این اشتباهات هنگام خرید پرهیز کنید",
                    body = verdict.whatToAvoid
                )
            }
        }

        item(key = "checklist_card") {
            Card(
                shape = MaterialTheme.shapes.large,
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.tertiaryContainer.copy(alpha = 0.65f)
                ),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.tertiary.copy(alpha = 0.5f)),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    Text(
                        text = "چک‌لیست نهایی در فروشگاه قبل از پرداخت",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onTertiaryContainer
                    )
                    verdict.buyingChecklist.forEach { item ->
                        Row(
                            verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Filled.CheckCircle,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier
                                    .padding(top = 2.dp)
                                    .size(18.dp)
                            )
                            Text(
                                text = item,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onTertiaryContainer
                            )
                        }
                    }
                }
            }
        }

        item(key = "final_master_note") {
            Card(
                shape = MaterialTheme.shapes.large,
                colors = CardDefaults.cardColors(
                    containerColor = MaterialTheme.colorScheme.primaryContainer
                ),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = "نتیجه‌گیری قطعی استاد چرم‌یار",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                    Text(
                        text = verdict.finalVerdictNote,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onPrimaryContainer
                    )
                }
            }
        }

        item(key = "regenerate_actions") {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                if (hasChatConversation) {
                    OutlinedButton(
                        onClick = onRefreshFromChat,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp)
                            .testTag("refresh_verdict_from_chat_button")
                    ) {
                        Icon(Icons.Filled.Refresh, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(text = stringResource(R.string.verdict_from_chat_btn))
                    }
                }
                OutlinedButton(
                    onClick = onOpenWizard,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("open_verdict_wizard_button")
                ) {
                    Icon(Icons.Filled.EditNote, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text("ساخت جمع‌بندی جدید با فرم انتخاب سریع")
                }
            }
        }
    }
}

@Composable
private fun VerdictSectionCard(
    icon: ImageVector,
    title: String,
    body: String,
    highlighted: Boolean = false
) {
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(
            containerColor = if (highlighted) {
                MaterialTheme.colorScheme.surface
            } else {
                MaterialTheme.colorScheme.surface
            }
        ),
        border = BorderStroke(
            width = if (highlighted) 1.5.dp else 1.dp,
            color = if (highlighted) {
                MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)
            } else {
                MaterialTheme.colorScheme.outlineVariant
            }
        ),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(20.dp)
                )
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.primary
                )
            }
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface
            )
        }
    }
}
