package com.example.ui

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.MediaStore
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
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
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.fragment.app.FragmentActivity
import androidx.webkit.WebViewAssetLoader
import com.example.R
import com.example.data.BiometricVault
import com.example.live.CallMonitorService
import com.example.live.LiveHelpers
import com.example.live.LiveNotifications
import com.example.live.LivePrefsStore
import org.json.JSONObject
import java.io.File

private class EmperorJsBridge(
    private val context: Context,
    initialTrustedHost: String,
    private val onOpenServerSettings: () -> Unit,
    private val onTopEdgeColorChange: (String) -> Unit,
) {
    var webView: WebView? = null

    @Volatile
    var trustedHost: String = initialTrustedHost

    @Volatile
    var currentPageUrl: String = ""

    /** فقط صفحه‌ی خود برنامه اجازه‌ی استفاده از اثر انگشت و رمز ذخیره‌شده را دارد */
    private fun isTrusted(): Boolean {
        val rawUrl = currentPageUrl
        if (rawUrl.isBlank()) return false
        val u = try {
            Uri.parse(rawUrl)
        } catch (_: Exception) {
            null
        } ?: return false
        val host = u.host?.lowercase().orEmpty()
        val scheme = u.scheme?.lowercase().orEmpty()
        val allowedHost = trustedHost
        return scheme == "https" && (
            (allowedHost.isNotBlank() && host == allowedHost) ||
                host == "appassets.androidplatform.net"
            )
    }
    private val activity: FragmentActivity? = run {
        var c: Context? = context
        while (c is ContextWrapper) {
            if (c is FragmentActivity) break
            c = c.baseContext
        }
        c as? FragmentActivity
    }
    private val vault: BiometricVault? = activity?.let { BiometricVault(it) }

    private fun sendToJs(obj: JSONObject) {
        val wv = webView ?: return
        wv.post { wv.evaluateJavascript("window.__onBio&&window.__onBio($obj)", null) }
    }

    @JavascriptInterface
    fun biometricAvailable(): Boolean = isTrusted() && vault?.isAvailable() == true

    @JavascriptInterface
    fun biometricEnabled(): Boolean = isTrusted() && vault?.isEnabled() == true

    @JavascriptInterface
    fun biometricDisable() { if (isTrusted()) vault?.disable() }

    @JavascriptInterface
    fun biometricEnroll(email: String, password: String) {
        if (!isTrusted()) return
        val v = vault ?: return
        activity?.runOnUiThread {
            v.enroll(email, password) { ok ->
                sendToJs(JSONObject().put("type", "enroll").put("ok", ok))
            }
        }
    }

    @JavascriptInterface
    fun biometricLogin() {
        if (!isTrusted()) return
        val v = vault ?: return
        activity?.runOnUiThread {
            v.unlock { email, pass ->
                val o = JSONObject().put("type", "login").put("ok", email != null)
                if (email != null) o.put("email", email).put("password", pass)
                sendToJs(o)
            }
        }
    }

    @JavascriptInterface
    fun isAndroidHost(): Boolean = true

    @JavascriptInterface
    fun openServerSettings() {
        if (!isTrusted()) return
        activity?.runOnUiThread { onOpenServerSettings() }
            ?: webView?.post { onOpenServerSettings() }
    }

    @JavascriptInterface
    fun reloadApp() {
        if (!isTrusted()) return
        val wv = webView ?: return
        wv.post { wv.reload() }
    }

    @JavascriptInterface
    fun setTopEdgeColor(hexColor: String) {
        if (!isTrusted()) return
        activity?.runOnUiThread { onTopEdgeColorChange(hexColor) }
            ?: webView?.post { onTopEdgeColorChange(hexColor) }
    }

    @JavascriptInterface
    fun saveTextFile(filename: String, content: String, mimeType: String) {
        if (!isTrusted()) return
        try {
            val safeName = filename.replace(Regex("[^a-zA-Z0-9._\\-\\u0600-\\u06FF]"), "_")
                .trimStart('.')
                .ifBlank { "emperor-export.csv" }
            val exportDir = File(context.cacheDir, "exports").apply { mkdirs() }
            val baseCanonical = exportDir.canonicalFile
            val outFile = File(baseCanonical, safeName).canonicalFile
            if (!outFile.path.startsWith(baseCanonical.path + File.separator)) return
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

    // --- پایش تماس زنده و حباب شناور (فقط از صفحه معتبر) ---

    @JavascriptInterface
    fun syncAccountSession(
        baseUrl: String,
        token: String,
        email: String,
        name: String,
        crmAllowed: Boolean,
    ): Boolean {
        if (!isTrusted()) return false
        val cleanUrl = LiveHelpers.normalizeBaseUrl(baseUrl)
        if (!LiveHelpers.isValidBaseUrl(cleanUrl)) return false
        val targetHost = try {
            Uri.parse(cleanUrl).host?.lowercase().orEmpty()
        } catch (_: Exception) {
            ""
        }
        val activeHost = trustedHost
        if (activeHost.isNotBlank() && activeHost != "appassets.androidplatform.net" && targetHost != activeHost) {
            return false
        }
        if (token.isBlank()) return false

        val saveRes = LivePrefsStore.saveSession(
            context = context,
            baseUrl = cleanUrl,
            token = token,
            email = email,
            name = name,
            crmEnabled = crmAllowed,
        )
        if (!saveRes.saved) return false

        if (saveRes.accountChanged) {
            LiveNotifications.cancelUserAlerts(context)
        }

        // اگر کاربر دسترسی CRM/تماس ندارد، سرویس تماس اصلاً شروع نمی‌شود و سرویس قبلی متوقف می‌شود
        if (!crmAllowed) {
            CallMonitorService.stop(context.applicationContext)
            return true
        }

        requestPostNotificationsIfNeeded()
        if (saveRes.accountChanged || !CallMonitorService.isRunning()) {
            CallMonitorService.restartForAccountSwitch(context.applicationContext)
        } else {
            CallMonitorService.start(context.applicationContext)
        }
        return true
    }

    @JavascriptInterface
    fun startCallMonitor(baseUrl: String, token: String): Boolean {
        if (!isTrusted()) return false
        return syncAccountSession(
            baseUrl = baseUrl,
            token = token,
            email = LivePrefsStore.getAccountEmail(context),
            name = LivePrefsStore.getAccountName(context),
            crmAllowed = true,
        )
    }

    @JavascriptInterface
    fun stopCallMonitor() {
        if (!isTrusted()) return
        LivePrefsStore.clearCredentials(context)
        LiveNotifications.cancelUserAlerts(context)
        CallMonitorService.stop(context.applicationContext)
    }

    @JavascriptInterface
    fun setActiveChatScope(scope: String) {
        if (!isTrusted()) return
        LiveNotifications.activeChatScope = scope.take(120)
    }

    private fun requestPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                activity?.let { act ->
                    act.runOnUiThread {
                        ActivityCompat.requestPermissions(
                            act,
                            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                            REQ_POST_NOTIFICATIONS,
                        )
                    }
                }
            }
        }
    }

    @JavascriptInterface
    fun canDrawOverlays(): Boolean {
        if (!isTrusted()) return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
    }

    @JavascriptInterface
    fun requestOverlayPermission() {
        if (!isTrusted()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:${context.packageName}"),
            )
            safeStartIntent(context, intent)
        }
    }

    @JavascriptInterface
    fun isCallMonitorRunning(): Boolean {
        if (!isTrusted()) return false
        return CallMonitorService.isRunning()
    }

    @JavascriptInterface
    fun isCallMonitorEnabled(): Boolean {
        if (!isTrusted()) return false
        return LivePrefsStore.isMonitorEnabled(context)
    }

    @JavascriptInterface
    fun getCallMonitorError(): String {
        if (!isTrusted()) return ""
        return LivePrefsStore.getLastError(context)
    }

    @JavascriptInterface
    fun setPortSipFallbackEnabled(enabled: Boolean) {
        if (!isTrusted()) return
        LivePrefsStore.setPortSipFallbackEnabled(context, enabled)
    }

    @JavascriptInterface
    fun isPortSipFallbackEnabled(): Boolean {
        if (!isTrusted()) return false
        return LivePrefsStore.isPortSipFallbackEnabled(context)
    }

    @JavascriptInterface
    fun hasNotificationListenerPermission(): Boolean {
        if (!isTrusted()) return false
        val flat = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners").orEmpty()
        return flat.contains(context.packageName)
    }

    @JavascriptInterface
    fun requestNotificationListenerPermission() {
        if (!isTrusted()) return
        safeStartIntent(context, Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
    }

    @JavascriptInterface
    fun isIgnoringBatteryOptimizations(): Boolean {
        if (!isTrusted()) return false
        return isBatteryExemptionGranted()
    }

    @JavascriptInterface
    fun openBatteryOptimizationSettings() {
        if (!isTrusted()) return
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        } else {
            Intent(Settings.ACTION_SETTINGS)
        }
        safeStartIntent(context, intent)
    }

    @JavascriptInterface
    fun permissionStatus(): String {
        if (!isTrusted()) return "{}"
        return JSONObject()
            .put("notifications", isNotificationPermissionGranted())
            .put("overlay", Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context))
            .put("battery", isBatteryExemptionGranted())
            .put("monitor", LivePrefsStore.isMonitorEnabled(context) || CallMonitorService.isRunning())
            .toString()
    }

    @JavascriptInterface
    fun requestNotificationPermission() {
        if (!isTrusted()) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            val act = activity
            if (!granted && act != null) {
                act.runOnUiThread {
                    ActivityCompat.requestPermissions(
                        act,
                        arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                        REQ_POST_NOTIFICATIONS,
                    )
                }
                return
            }
        }
        openAppNotificationSettings()
    }

    @JavascriptInterface
    fun requestBatteryExemption() {
        if (!isTrusted()) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            safeStartIntent(context, Intent(Settings.ACTION_SETTINGS))
            return
        }
        if (hasRequestedPermission(Manifest.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)) {
            val direct = Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:${context.packageName}"),
            )
            try {
                direct.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(direct)
                return
            } catch (_: Exception) {
                // Fallback below
            }
        }
        safeStartIntent(context, Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
    }

    private fun isNotificationPermissionGranted(): Boolean {
        val enabled = try {
            NotificationManagerCompat.from(context).areNotificationsEnabled()
        } catch (_: Exception) {
            false
        }
        if (!enabled) return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun isBatteryExemptionGranted(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
        return pm.isIgnoringBatteryOptimizations(context.packageName)
    }

    private fun openAppNotificationSettings() {
        val appSettings = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.parse("package:${context.packageName}"),
        )
        val notifIntent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            }
        } else {
            appSettings
        }
        try {
            notifIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(notifIntent)
        } catch (_: Exception) {
            safeStartIntent(context, appSettings)
        }
    }

    private fun hasRequestedPermission(permission: String): Boolean {
        return try {
            val pm = context.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong()),
                )
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(context.packageName, PackageManager.GET_PERMISSIONS)
            }
            info.requestedPermissions?.contains(permission) == true
        } catch (_: Exception) {
            false
        }
    }

    private companion object {
        const val REQ_POST_NOTIFICATIONS = 4201
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun EmperorWebView(
    targetUrl: String,
    reloadSignal: Int,
    homeSignal: Int,
    onWebViewReady: (WebView) -> Unit,
    onPageStarted: () -> Unit,
    onPageFinished: (Boolean) -> Unit,
    onProgressChanged: (Int) -> Unit,
    onPageError: (String) -> Unit,
    onOpenServerSettings: () -> Unit = {},
    onTopEdgeColorChange: (String) -> Unit = {},
    pendingProfilePhone: String? = null,
    onConsumeProfilePhone: () -> Unit = {},
    pendingLiveAction: String? = null,
    onConsumeLiveAction: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var pendingFileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    var pendingPermissionRequest by remember { mutableStateOf<PermissionRequest?>(null) }
    var pendingCameraUri by remember { mutableStateOf<Uri?>(null) }
    var pendingFileChooserParams by remember { mutableStateOf<WebChromeClient.FileChooserParams?>(null) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var bridgeRef by remember { mutableStateOf<EmperorJsBridge?>(null) }
    var lastLoadedUrl by remember { mutableStateOf("") }
    var pageReady by remember { mutableStateOf(false) }

    val filePickerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        Toast.makeText(context, "عیب‌یابی: انتخاب‌گر فایل برگشت (${uris.size} فایل)", Toast.LENGTH_SHORT).show()
        pendingFileCallback?.onReceiveValue(uris.toTypedArray())
        pendingFileCallback = null
    }

    val fileChooserLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        val camUri = pendingCameraUri
        pendingCameraUri = null
        Toast.makeText(context, "عیب‌یابی: نتیجه انتخاب‌گر کد ${result.resultCode}", Toast.LENGTH_SHORT).show()
        if (callback == null) return@rememberLauncherForActivityResult
        if (result.resultCode != Activity.RESULT_OK) {
            callback.onReceiveValue(emptyArray())
            return@rememberLauncherForActivityResult
        }
        val data = result.data
        val uris = mutableListOf<Uri>()
        val clip = data?.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { uris.add(it) }
            }
        } else if (data?.data != null) {
            uris.add(data.data!!)
        } else if (camUri != null) {
            uris.add(camUri)
        }
        callback.onReceiveValue(uris.toTypedArray())
    }

    val cameraLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture(),
    ) { ok ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        val camUri = pendingCameraUri
        pendingCameraUri = null
        if (callback != null) {
            callback.onReceiveValue(if (ok && camUri != null) arrayOf(camUri) else emptyArray())
        }
    }

    fun launchChooserForParams(fileChooserParams: WebChromeClient.FileChooserParams?, allowCamera: Boolean) {
        val rawTypes = fileChooserParams?.acceptTypes
            ?.filter { it.isNotBlank() && it.contains("/") }
            ?: emptyList()
        val wantsImage = rawTypes.isEmpty() || rawTypes.any { it.startsWith("image/") }
        val mimeTypes = rawTypes.toTypedArray().takeIf { it.isNotEmpty() } ?: arrayOf("*/*")
        val cameraCaptureRequested = fileChooserParams?.isCaptureEnabled == true && wantsImage

        var cameraIntent: Intent? = null
        var createdUri: Uri? = null
        if (allowCamera && wantsImage && ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            try {
                val imgFile = File.createTempFile("emperor_cam_", ".jpg", context.cacheDir)
                createdUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", imgFile)
                cameraIntent = Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                    putExtra(MediaStore.EXTRA_OUTPUT, createdUri)
                    addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
            } catch (_: Exception) {
                cameraIntent = null
                createdUri = null
            }
        }

        if (cameraCaptureRequested && createdUri != null) {
            pendingCameraUri = createdUri
            try {
                cameraLauncher.launch(createdUri)
                return
            } catch (_: Exception) {
                pendingCameraUri = null
            }
        }

        try {
            if (cameraIntent != null && createdUri != null) {
                pendingCameraUri = createdUri
                val galleryIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
                    if (mimeTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                val chooser = Intent.createChooser(galleryIntent, "انتخاب عکس یا فایل").apply {
                    putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                }
                fileChooserLauncher.launch(chooser)
            } else {
                filePickerLauncher.launch(mimeTypes)
            }
        } catch (e1: Exception) {
            pendingCameraUri = null
            // fallback 1: plain system picker, no camera
            var ok = false
            try {
                val plain = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (mimeTypes.size == 1) mimeTypes[0] else "*/*"
                    if (mimeTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes)
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                fileChooserLauncher.launch(plain)
                ok = true
            } catch (_: Exception) {
            }
            if (!ok) {
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = null
                Toast.makeText(context, "باز کردن دوربین یا گالری ناموفق بود: " + (e1.javaClass.simpleName) + " " + (e1.message ?: ""), Toast.LENGTH_LONG).show()
            }
        }
    }

    val runtimePermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) { results ->
        val req = pendingPermissionRequest
        pendingPermissionRequest = null
        if (req != null) {
            val grantedResources = req.resources.filter { res ->
                when (res) {
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                        results[Manifest.permission.RECORD_AUDIO] == true ||
                            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                        results[Manifest.permission.CAMERA] == true ||
                            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                    else -> false
                }
            }.toTypedArray()
            if (grantedResources.isNotEmpty()) {
                safeGrant(req, grantedResources)
            } else {
                safeDeny(req)
                Toast.makeText(context, "مجوز میکروفون یا دوربین داده نشد.", Toast.LENGTH_SHORT).show()
            }
        }
        val params = pendingFileChooserParams
        pendingFileChooserParams = null
        if (params != null && pendingFileCallback != null) {
            val camOk = results[Manifest.permission.CAMERA] == true ||
                ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            launchChooserForParams(params, allowCamera = camOk)
        }
    }

    val assetLoader = remember(context) {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()
    }

    LaunchedEffect(targetUrl, homeSignal) {
        val wv = webViewRef ?: return@LaunchedEffect
        bridgeRef?.trustedHost = Uri.parse(targetUrl).host?.lowercase().orEmpty()
        if (targetUrl != lastLoadedUrl || homeSignal > 0) {
            lastLoadedUrl = targetUrl
            bridgeRef?.currentPageUrl = targetUrl
            wv.loadUrl(targetUrl)
        }
    }

    LaunchedEffect(reloadSignal) {
        if (reloadSignal > 0) {
            pageReady = false
            webViewRef?.reload()
        }
    }

    LaunchedEffect(pendingProfilePhone, pageReady, webViewRef) {
        val phone = pendingProfilePhone?.let { LiveHelpers.normalizePhoneDigits(it) }.orEmpty()
        val wv = webViewRef ?: return@LaunchedEffect
        if (phone.length >= 10 && pageReady) {
            wv.post {
                wv.evaluateJavascript("window.__openLiveProfile && window.__openLiveProfile('$phone')", null)
            }
            onConsumeProfilePhone()
        }
    }

    LaunchedEffect(pendingLiveAction, pageReady, webViewRef) {
        val act = pendingLiveAction ?: return@LaunchedEffect
        val wv = webViewRef ?: return@LaunchedEffect
        val allowed = act == "chat" || act == "unreported" || act.startsWith("chat:dm:") || act.startsWith("chat:ch:")
        if (pageReady && allowed) {
            val quoted = JSONObject.quote(act)
            wv.post {
                wv.evaluateJavascript("window.__openLiveProfile && window.__openLiveProfile($quoted)", null)
            }
            onConsumeLiveAction()
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            pendingFileCallback?.onReceiveValue(null)
            pendingFileCallback = null
            bridgeRef?.webView = null
            bridgeRef = null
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
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    cacheMode = WebSettings.LOAD_DEFAULT
                    useWideViewPort = true
                    loadWithOverviewMode = true
                }

                val webViewInstance = this
                val initialTrustedHost = Uri.parse(targetUrl).host?.lowercase().orEmpty()
                val bridge = EmperorJsBridge(
                    context = ctx,
                    initialTrustedHost = initialTrustedHost,
                    onOpenServerSettings = onOpenServerSettings,
                    onTopEdgeColorChange = onTopEdgeColorChange,
                ).apply {
                    webView = webViewInstance
                    currentPageUrl = targetUrl
                }
                bridgeRef = bridge
                addJavascriptInterface(bridge, "EmperorAndroid")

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
                        // سایت‌های بیرونی داخل برنامه باز نمی‌شوند تا به اثر انگشت و رمز دسترسی نداشته باشند
                        val activeTrustedHost = bridge.trustedHost
                        if ((activeTrustedHost.isBlank() || host != activeTrustedHost) && host != "appassets.androidplatform.net") {
                            safeStartIntent(ctx, Intent(Intent.ACTION_VIEW, uri))
                            return true
                        }
                        return false
                    }

                    override fun onPageStarted(view: WebView?, url: String?, favicon: android.graphics.Bitmap?) {
                        pageReady = false
                        if (!url.isNullOrBlank()) {
                            bridge.currentPageUrl = url
                        }
                        onPageStarted()
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        if (!url.isNullOrBlank()) {
                            bridge.currentPageUrl = url
                        }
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

                    override fun onPermissionRequest(request: PermissionRequest?) {
                        if (request == null) return
                        val originHost = try {
                            request.origin?.host?.lowercase().orEmpty()
                        } catch (_: Exception) {
                            ""
                        }
                        val allowedHost = bridgeRef?.trustedHost.orEmpty()
                        val isTrustedOrigin = (allowedHost.isNotBlank() && originHost == allowedHost) ||
                            originHost == "appassets.androidplatform.net"
                        if (!isTrustedOrigin) {
                            safeDeny(request)
                            return
                        }
                        val neededPerms = mutableListOf<String>()
                        val immediateResources = mutableListOf<String>()
                        for (res in request.resources) {
                            when (res) {
                                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                                    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                                        immediateResources.add(res)
                                    } else {
                                        neededPerms.add(Manifest.permission.RECORD_AUDIO)
                                    }
                                }
                                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                                    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                                        immediateResources.add(res)
                                    } else {
                                        neededPerms.add(Manifest.permission.CAMERA)
                                    }
                                }
                            }
                        }
                        if (neededPerms.isEmpty()) {
                            if (immediateResources.isNotEmpty()) {
                                safeGrant(request, immediateResources.toTypedArray())
                            } else {
                                safeDeny(request)
                            }
                        } else {
                            pendingPermissionRequest?.let { safeDeny(it) }
                            pendingPermissionRequest = request
                            runtimePermissionLauncher.launch(neededPerms.toTypedArray())
                        }
                    }

                    override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                        if (request != null && pendingPermissionRequest == request) {
                            pendingPermissionRequest = null
                        }
                    }

                    override fun onShowFileChooser(
                        webView: WebView?,
                        filePathCallback: ValueCallback<Array<Uri>>?,
                        fileChooserParams: FileChooserParams?,
                    ): Boolean {
                        Toast.makeText(context, "عیب‌یابی: درخواست انتخاب فایل رسید", Toast.LENGTH_SHORT).show()
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = filePathCallback
                        val wantsCamera = fileChooserParams?.isCaptureEnabled == true
                        val hasCamPerm = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
                        if (wantsCamera && !hasCamPerm) {
                            pendingFileChooserParams = fileChooserParams
                            runtimePermissionLauncher.launch(arrayOf(Manifest.permission.CAMERA))
                            return true
                        }
                        launchChooserForParams(fileChooserParams, allowCamera = hasCamPerm)
                        return true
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

private fun safeGrant(request: PermissionRequest, resources: Array<String>) {
    try {
        request.grant(resources)
    } catch (_: Exception) {
        // Request was already answered or cancelled by WebView.
    }
}

private fun safeDeny(request: PermissionRequest) {
    try {
        request.deny()
    } catch (_: Exception) {
        // Request was already answered or cancelled by WebView.
    }
}

private fun safeStartIntent(context: Context, intent: Intent) {
    try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    } catch (_: Exception) {
        // No handler app installed
    }
}
