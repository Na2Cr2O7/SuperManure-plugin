package com.supermanure.android

import android.webkit.JavascriptInterface

/** Synchronous bridge injected as window.SuperManureBridge on the local WebView origin. */
class ApiBridge(private val host: EngineHost) {
    @JavascriptInterface
    fun api(method: String?, pathAndQuery: String?, bodyText: String?): String =
        host.handleApi(method ?: "GET", pathAndQuery ?: "/", bodyText ?: "")

    @JavascriptInterface
    fun ping(): String = """{"ok":true,"data":{"contractVersion":1,"running":true}}"""
}
