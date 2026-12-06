package com.example.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.ContactsContract
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import com.example.R
import org.json.JSONObject
import java.io.File

private class EmperorJsBridge(
    private val context: Context,
    private val onPickContactRequest: () -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())

    @JavascriptInterface
    fun pickContact() {
        mainHandler.post { onPickContactRequest() }
    }

    @JavascriptInterface
    fun saveTextFile(filename: String, content: String, mimeType: String) {
        try {
            val safeName = filename.replace(Regex("[^a-zA-Z0-9._\\-\\u0600-\\u06FF]"), "_")
                .ifBlank { "emperor-export.csv" }
            val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
            val outFile = File(exportDir, safeName)
            outFile.writeText(content, Charsets.UTF_8)

            val uri = FileProvider.getUriForFile(
                context,
                "${context.packageName}.fileprovider",
                outFile,
            )
            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType.ifBlank { "text/plain" }
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, safeName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(shareIntent, safeName).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
        } catch (_: Exception) {
            Toast.makeText(context, context.getString(R.string.file_exported_msg), Toast.LENGTH_SHORT).show()
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun EmperorWebView(
    targetUrl: String,
    reloadSignal: Int,
    homeSignal: Int,
    sharedText: String? = null,
    onSharedTextConsumed: () -> Unit = {},
    onWebViewReady: (WebView) -> Unit,
    onPageStarted: () -> Unit,
    onPageFinished: (Boolean) -> Unit,
    onProgressChanged: (Int) -> Unit,
    onPageError: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var pendingFileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var lastLoadedUrl by remember { mutableStateOf("") }
    var pageReady by remember { mutableStateOf(false) }

    val filePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        pendingFileCallback?.onReceiveValue(uris.toTypedArray())
        pendingFileCallback = null
    }

    // Zero-permission Android Contact Picker (Creator Program compliant — reads only user-selected contact)
    val contactPickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@rememberLauncherForActivityResult
        val contactUri = result.data?.data ?: return@rememberLauncherForActivityResult
        val (name, phone) = queryPickedPhoneContact(context, contactUri)
        if (name.isNotBlank() || phone.isNotBlank()) {
            val jsName = JSONObject.quote(name)
            val jsPhone = JSONObject.quote(phone)
            webViewRef?.evaluateJavascript(
                "window.__onAndroidContactPicked && window.__onAndroidContactPicked($jsName, $jsPhone);",
                null,
            )
        }
    }

    val assetLoader = remember(context) {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()
    }

    LaunchedEffect(targetUrl, homeSignal) {
        val wv = webViewRef ?: return@LaunchedEffect
        if (targetUrl != lastLoadedUrl || homeSignal > 0) {
            pageReady = false
            lastLoadedUrl = targetUrl
            wv.loadUrl(targetUrl)
        }
    }

    LaunchedEffect(reloadSignal) {
        if (reloadSignal > 0) {
            pageReady = false
            webViewRef?.reload()
        }
    }

    LaunchedEffect(sharedText, pageReady) {
        val text = sharedText?.trim().orEmpty()
        val wv = webViewRef
        if (text.isNotEmpty() && pageReady && wv != null) {
            val jsText = JSONObject.quote(text)
            wv.evaluateJavascript(
                "window.__onAndroidSharedText && window.__onAndroidSharedText($jsText);",
                null,
            )
            onSharedTextConsumed()
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = null
        }
    }

    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                // بدون این، ارتفاع dvh در CSS صفر حساب می‌شود و پنجره‌ها به شکل یک خط دیده می‌شوند
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = true
                    allowFileAccess = false
                    allowContentAccess = true
                    loadsImagesAutomatically = true
                    mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                    cacheMode = WebSettings.LOAD_DEFAULT
                    useWideViewPort = true
                    loadWithOverviewMode = true
                }

                addJavascriptInterface(
                    EmperorJsBridge(
                        context = ctx,
                        onPickContactRequest = {
                            try {
                                val pickIntent = Intent(
                                    Intent.ACTION_PICK,
                                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                                )
                                contactPickerLauncher.launch(pickIntent)
                            } catch (_: Exception) {
                                // Contact picker unavailable
                            }
                        },
                    ),
                    "EmperorAndroid",
                )

                webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView,
                        request: WebResourceRequest,
                    ): WebResourceResponse? {
                        return assetLoader.shouldInterceptRequest(request.url)
                    }

                    override fun shouldOverrideUrlLoading(
                        view: WebView,
                        request: WebResourceRequest,
                    ): Boolean {
                        val uri = request.url
                        val scheme = uri.scheme?.lowercase().orEmpty()

                        if (scheme == "tel") {
                            safeStartIntent(ctx, Intent(Intent.ACTION_DIAL, uri))
                            return true
                        }
                        if (scheme == "sms" || scheme == "smsto" || scheme == "mailto") {
                            safeStartIntent(ctx, Intent(Intent.ACTION_SENDTO, uri))
                            return true
                        }

                        val host = uri.host?.lowercase().orEmpty()
                        val externalHosts = setOf(
                            "wa.me", "api.whatsapp.com", "t.me", "ble.ir", "eitaa.com", "tracking.post.ir",
                        )
                        if (host in externalHosts) {
                            safeStartIntent(ctx, Intent(Intent.ACTION_VIEW, uri))
                            return true
                        }

                        if (scheme != "http" && scheme != "https") {
                            safeStartIntent(ctx, Intent(Intent.ACTION_VIEW, uri))
                            return true
                        }
                        return false
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                        pageReady = false
                        onPageStarted()
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        pageReady = true
                        onPageFinished(view?.canGoBack() == true)
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?,
                    ) {
                        if (request?.isForMainFrame == true) {
                            onPageError(error?.description?.toString().orEmpty())
                        }
                    }
                }

                webChromeClient = object : WebChromeClient() {
                    override fun onProgressChanged(view: WebView?, newProgress: Int) {
                        onProgressChanged(newProgress)
                    }

                    override fun onShowFileChooser(
                        webView: WebView?,
                        filePathCallback: ValueCallback<Array<Uri>>?,
                        fileChooserParams: FileChooserParams?,
                    ): Boolean {
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = filePathCallback
                        val mimeTypes = fileChooserParams?.acceptTypes
                            ?.filter { it.isNotBlank() && it.contains("/") }
                            ?.toTypedArray()
                            ?.takeIf { it.isNotEmpty() }
                            ?: arrayOf("*/*")
                        return try {
                            filePickerLauncher.launch(mimeTypes)
                            true
                        } catch (_: Exception) {
                            pendingFileCallback = null
                            false
                        }
                    }
                }

                webViewRef = this
                onWebViewReady(this)
                lastLoadedUrl = targetUrl
                loadUrl(targetUrl)
            }
        },
    )
}

private fun queryPickedPhoneContact(context: Context, uri: Uri): Pair<String, String> {
    var name = ""
    var phone = ""
    try {
        val projection = arrayOf(
            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
            ContactsContract.CommonDataKinds.Phone.NUMBER,
        )
        context.contentResolver.query(uri, projection, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)
                val numIdx = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER)
                if (nameIdx >= 0) name = cursor.getString(nameIdx).orEmpty()
                if (numIdx >= 0) phone = cursor.getString(numIdx).orEmpty()
            }
        }
    } catch (_: Exception) {
        // Ignore query error
    }
    return name to phone
}

private fun safeStartIntent(context: Context, intent: Intent) {
    try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    } catch (_: Exception) {
        // No handler app installed
    }
}
