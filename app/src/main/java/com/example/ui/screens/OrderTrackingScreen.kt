package com.example.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.LocalShipping
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Security
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.R

private enum class OrderStatusUi(val label: String) {
    ALL("همه"),
    PENDING("در انتظار"),
    PACKING("بسته‌بندی"),
    SHIPPED("ارسال‌شده")
}

private data class TrackingOrderItem(
    val code: Int,
    val customerName: String,
    val city: String,
    val product: String,
    val amountToman: String,
    val status: OrderStatusUi,
    val barcode: String = ""
)

@Composable
fun OrderTrackingScreen() {
    val orders = remember {
        mutableStateListOf(
            TrackingOrderItem(
                code = 1001,
                customerName = "امیرحسین رضایی",
                city = "تهران",
                product = "کفش دربی چرم گاوی قهوه‌ای · سایز ۴۲",
                amountToman = "۴٬۸۵۰٬۰۰۰ تومان",
                status = OrderStatusUi.SHIPPED,
                barcode = "987654321012345678901234"
            ),
            TrackingOrderItem(
                code = 1002,
                customerName = "مریم کاظمی",
                city = "اصفهان",
                product = "کیف دوشی چرم فلوتر عسلی",
                amountToman = "۳٬۹۰۰٬۰۰۰ تومان",
                status = OrderStatusUi.PACKING
            ),
            TrackingOrderItem(
                code = 1003,
                customerName = "سهیل مرادی",
                city = "شیراز",
                product = "نیم‌بوت چرم هورس مشکی · سایز ۴۳",
                amountToman = "۶٬۲۰۰٬۰۰۰ تومان",
                status = OrderStatusUi.PENDING
            )
        )
    }

    var searchQuery by remember { mutableStateOf("") }
    var selectedFilter by remember { mutableStateOf(OrderStatusUi.ALL) }
    var barcodeDialogOrder by remember { mutableStateOf<TrackingOrderItem?>(null) }
    var barcodeInput by remember { mutableStateOf("") }
    var showNewOrderDialog by remember { mutableStateOf(false) }

    val filteredOrders = orders.filter { order ->
        val matchesStatus = selectedFilter == OrderStatusUi.ALL || order.status == selectedFilter
        val q = searchQuery.trim()
        val matchesQuery = q.isEmpty() ||
            order.customerName.contains(q, ignoreCase = true) ||
            order.city.contains(q, ignoreCase = true) ||
            order.product.contains(q, ignoreCase = true) ||
            order.barcode.contains(q, ignoreCase = true) ||
            order.code.toString().contains(q)
        matchesStatus && matchesQuery
    }

    val unshippedCount = orders.count { it.status == OrderStatusUi.PENDING || it.status == OrderStatusUi.PACKING }
    val shippedCount = orders.count { it.status == OrderStatusUi.SHIPPED }

    Scaffold(
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        floatingActionButton = {
            FloatingActionButton(
                onClick = { showNewOrderDialog = true },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.testTag("add_tracking_order_fab")
            ) {
                Icon(
                    imageVector = Icons.Filled.Add,
                    contentDescription = stringResource(R.string.tracking_add_order)
                )
            }
        }
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .windowInsetsPadding(WindowInsets.statusBars),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.primaryContainer
                    ),
                    shape = RoundedCornerShape(20.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Column(
                        modifier = Modifier.padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Filled.LocalShipping,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onPrimaryContainer
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(
                                text = stringResource(R.string.tracking_title),
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold,
                                color = MaterialTheme.colorScheme.onPrimaryContainer
                            )
                        }
                        Text(
                            text = stringResource(R.string.tracking_subtitle),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.85f)
                        )
                    }
                }
            }

            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    SummaryMetricCard(
                        title = "در صف ارسال",
                        value = "$unshippedCount سفارش",
                        modifier = Modifier.weight(1f)
                    )
                    SummaryMetricCard(
                        title = "ارسال‌شده",
                        value = "$shippedCount مرسوله",
                        modifier = Modifier.weight(1f)
                    )
                }
            }

            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("tracking_search_input"),
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    leadingIcon = {
                        Icon(imageVector = Icons.Filled.Search, contentDescription = null)
                    },
                    placeholder = {
                        Text(text = stringResource(R.string.tracking_search_hint))
                    }
                )
            }

            item {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(OrderStatusUi.entries) { st ->
                        FilterChip(
                            selected = selectedFilter == st,
                            onClick = { selectedFilter = st },
                            label = { Text(st.label) },
                            modifier = Modifier.testTag("tracking_filter_${st.name.lowercase()}")
                        )
                    }
                }
            }

            items(filteredOrders, key = { it.code }) { order ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("tracking_order_card_${order.code}")
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "#${order.code} · ${order.customerName}",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Surface(
                                color = if (order.status == OrderStatusUi.SHIPPED) {
                                    MaterialTheme.colorScheme.tertiaryContainer
                                } else {
                                    MaterialTheme.colorScheme.secondaryContainer
                                },
                                shape = RoundedCornerShape(999.dp)
                            ) {
                                Text(
                                    text = order.status.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                                )
                            }
                        }

                        Text(
                            text = "${order.product} · ${order.city}",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )

                        Text(
                            text = order.amountToman,
                            style = MaterialTheme.typography.bodyMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = MaterialTheme.colorScheme.primary
                        )

                        if (order.barcode.isNotBlank()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    imageVector = Icons.Filled.CheckCircle,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "کد رهگیری: ${order.barcode}",
                                    style = MaterialTheme.typography.labelMedium
                                )
                            }
                        }

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(
                                onClick = {
                                    barcodeDialogOrder = order
                                    barcodeInput = order.barcode
                                },
                                modifier = Modifier.testTag("barcode_btn_${order.code}")
                            ) {
                                Text(text = if (order.barcode.isBlank()) "ثبت بارکد پست" else "ویرایش بارکد")
                            }

                            if (order.status == OrderStatusUi.PENDING) {
                                Button(
                                    onClick = {
                                        val idx = orders.indexOfFirst { it.code == order.code }
                                        if (idx >= 0) {
                                            orders[idx] = orders[idx].copy(status = OrderStatusUi.PACKING)
                                        }
                                    }
                                ) {
                                    Text("شروع بسته‌بندی")
                                }
                            }
                        }
                    }
                }
            }

            item {
                Card(
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.surfaceVariant
                    ),
                    shape = RoundedCornerShape(16.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Filled.Security,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary
                        )
                        Spacer(modifier = Modifier.width(10.dp))
                        Text(
                            text = stringResource(R.string.tracking_web_note),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
                Spacer(modifier = Modifier.height(72.dp))
            }
        }
    }

    barcodeDialogOrder?.let { target ->
        AlertDialog(
            onDismissRequest = { barcodeDialogOrder = null },
            title = { Text("ثبت کد رهگیری ۲۴ رقمی (#${target.code})") },
            text = {
                OutlinedTextField(
                    value = barcodeInput,
                    onValueChange = { barcodeInput = it.filter { ch -> ch.isDigit() }.take(24) },
                    label = { Text("کد رهگیری پست (۲۴ رقم)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            },
            confirmButton = {
                Button(
                    enabled = barcodeInput.length == 24,
                    onClick = {
                        val idx = orders.indexOfFirst { it.code == target.code }
                        if (idx >= 0) {
                            orders[idx] = orders[idx].copy(
                                barcode = barcodeInput,
                                status = OrderStatusUi.SHIPPED
                            )
                        }
                        barcodeDialogOrder = null
                    }
                ) {
                    Text("ذخیره و ارسال‌شده")
                }
            },
            dismissButton = {
                TextButton(onClick = { barcodeDialogOrder = null }) {
                    Text("انصراف")
                }
            }
        )
    }

    if (showNewOrderDialog) {
        var name by remember { mutableStateOf("") }
        var city by remember { mutableStateOf("") }
        var product by remember { mutableStateOf("") }

        AlertDialog(
            onDismissRequest = { showNewOrderDialog = false },
            title = { Text("ثبت سریع سفارش جدید") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("نام مشتری") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = city,
                        onValueChange = { city = it },
                        label = { Text("شهر مقصد") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = product,
                        onValueChange = { product = it },
                        label = { Text("محصول چرم") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                Button(
                    enabled = name.isNotBlank() && product.isNotBlank(),
                    onClick = {
                        val nextCode = (orders.maxOfOrNull { it.code } ?: 1000) + 1
                        orders.add(
                            0,
                            TrackingOrderItem(
                                code = nextCode,
                                customerName = name.trim(),
                                city = city.trim().ifBlank { "تهران" },
                                product = product.trim(),
                                amountToman = "۴٬۲۰۰٬۰۰۰ تومان",
                                status = OrderStatusUi.PENDING
                            )
                        )
                        showNewOrderDialog = false
                    }
                ) {
                    Text("ثبت سفارش")
                }
            },
            dismissButton = {
                TextButton(onClick = { showNewOrderDialog = false }) {
                    Text("انصراف")
                }
            }
        )
    }
}

@Composable
private fun SummaryMetricCard(
    title: String,
    value: String,
    modifier: Modifier = Modifier
) {
    Card(
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        shape = RoundedCornerShape(16.dp),
        modifier = modifier
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = value,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.primary
            )
        }
    }
}
