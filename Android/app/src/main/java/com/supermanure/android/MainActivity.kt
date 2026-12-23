package com.supermanure.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.provider.Settings
import android.view.KeyEvent
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import java.io.IOException

/**
 * Stage 2 UI host: binds the foreground engine service, injects SuperManureBridge,
 * and renders the unmodified WebUI from assets/web. No HTTP server or browser fallback.
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private var bound = false
    private var loaded = false

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            val impl = (service as? SuperManureService.LocalBinder)?.service()
            val error = impl?.errorMessage
            val bridge = impl?.bridge
            if (error != null || bridge == null) {
                showEngineError(error ?: "引擎未就绪")
                return
            }
            if (!loaded) {
                loaded = true
                webView.addJavascriptInterface(bridge, BRIDGE_NAME)
                webView.loadUrl("https://$APP_ORIGIN_HOST/index.html")
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            // Service restarted by system; re-bind on next resume.
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val assetLoader = WebViewAssetLoader.Builder()
            .setDomain(APP_ORIGIN_HOST)
            .addPathHandler("/", WebViewAssetLoader.PathHandler { path -> loadWebAsset(path) })
            .build()

        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            // Required for window.confirm()/alert()/prompt(); without a WebChromeClient
            // WebView silently makes confirm() return false.
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest,
                ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

                override fun shouldOverrideUrlLoading(
                    view: WebView,
                    request: WebResourceRequest,
                ): Boolean {
                    val uri = request.url
                    return !(uri.scheme == "https" && uri.host == APP_ORIGIN_HOST)
                }
            }
        }
        setContentView(webView)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }

        SuperManureService.start(this)
        bindService(Intent(this, SuperManureService::class.java), connection, BIND_AUTO_CREATE)
        bound = true
        warnIfOldWebView()
    }

    /** Core is WebView 81 compatible, but old WebViews still get an explicit notice. */
    private fun warnIfOldWebView() {
        val info = webViewPackageInfo() ?: return
        val version = info.versionName ?: return
        val major = version.substringBefore('.').toIntOrNull() ?: return
        if (major >= MIN_WEBVIEW_MAJOR) return
        AlertDialog.Builder(this)
            .setTitle("Android WebView 版本过低")
            .setMessage(
                "检测到 Android WebView $version（主版本 $major），低于建议版本 $MIN_WEBVIEW_MAJOR。\n" +
                    "老版本 WebView 可能导致设置界面显示或脚本功能异常；已做兼容处理，仍建议更新「Android System WebView」后使用。"
            )
            .setPositiveButton("更新 WebView") { _, _ -> openWebViewUpdate(info.packageName) }
            .setNegativeButton("继续使用", null)
            .setCancelable(true)
            .show()
    }

    private fun webViewPackageInfo(): PackageInfo? {
        // android.webkit.WebViewFactory#getCurrentWebViewPackage is hidden; try reflection first.
        try {
            val factory = Class.forName("android.webkit.WebViewFactory")
            val info = factory.getMethod("getCurrentWebViewPackage").invoke(null) as? PackageInfo
            if (info != null) return info
        } catch (_: Throwable) {
            // Fall back to known WebView provider packages.
        }
        for (candidate in listOf("com.google.android.webview", "com.android.webview")) {
            try {
                return packageManager.getPackageInfo(candidate, 0)
            } catch (_: PackageManager.NameNotFoundException) {
                // Try the next candidate.
            }
        }
        return null
    }

    private fun openWebViewUpdate(pkg: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg")))
            return
        } catch (_: ActivityNotFoundException) {
            // No app store installed.
        }
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$pkg")))
            return
        } catch (_: ActivityNotFoundException) {
            // No browser installed.
        }
        try {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg")))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, "请到系统设置中更新 Android System WebView", Toast.LENGTH_LONG).show()
        }
    }

    override fun onDestroy() {
        if (bound) {
            unbindService(connection)
            bound = false
        }
        webView.destroy()
        super.onDestroy()
    }

    private fun showEngineError(message: String) {
        val safe = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        val html = """
            <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>引擎启动失败</title></head>
            <body style="font:16px/1.6 sans-serif;padding:24px;color:#222">
            <h2>引擎启动失败</h2><p>$safe</p>
            </body></html>
        """.trimIndent()
        webView.loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null)
    }

    private fun loadWebAsset(path: String): WebResourceResponse? {
        val relative = path.trimStart('/')
        if (relative.isEmpty() || relative.contains("..") || relative.contains('\\')) return null
        val assetPath = "web/$relative"
        return try {
            val stream = assets.open(assetPath)
            val (mime, encoding) = when (assetPath.substringAfterLast('.', "")) {
                "html" -> "text/html" to "utf-8"
                "js" -> "text/javascript" to "utf-8"
                "css" -> "text/css" to "utf-8"
                "png" -> "image/png" to null
                "svg" -> "image/svg+xml" to "utf-8"
                else -> "application/octet-stream" to null
            }
            WebResourceResponse(mime, encoding, stream).apply {
                setResponseHeaders(mapOf("Cache-Control" to "no-store"))
            }
        } catch (_: IOException) {
            WebResourceResponse("text/plain", "utf-8", null).apply {
                setStatusCodeAndReasonPhrase(404, "Not Found")
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    companion object {
        private const val APP_ORIGIN_HOST = "appassets.androidplatform.net"
        private const val BRIDGE_NAME = "SuperManureBridge"
        private const val MIN_WEBVIEW_MAJOR = 100
    }
}
