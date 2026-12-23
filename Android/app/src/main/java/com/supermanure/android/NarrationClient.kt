package com.supermanure.android

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** OpenAI-compatible chat/completions client. Never logs the API key. */
class NarrationClient {
    sealed interface Outcome {
        data class Text(val value: String) : Outcome
        data class Failed(val message: String) : Outcome
    }

    private val client = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(90, TimeUnit.SECONDS)
        .build()

    fun generate(
        config: ModelConfigStore.Config,
        systemPrompt: String,
        userPrompt: String,
        maxTokens: Int,
    ): Outcome {
        if (config.endpoint.isBlank() || config.apiKey.isBlank() || config.model.isBlank()) {
            return Outcome.Failed(NOT_CONFIGURED)
        }
        var tokens = maxTokens.coerceIn(64, 32768)
        for (attempt in 0 until 3) {
            val payload = JSONObject()
                .put("model", config.model)
                .put("messages", JSONArray()
                    .put(JSONObject().put("role", "system").put("content", systemPrompt))
                    .put(JSONObject().put("role", "user").put("content", userPrompt)))
                .put("max_tokens", tokens)
                .put("stream", false)
                .toString()
            val request = Request.Builder()
                .url(config.endpoint)
                .header("Authorization", "Bearer ${config.apiKey}")
                .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .build()
            try {
                client.newCall(request).execute().use { response ->
                    val text = response.body?.string() ?: ""
                    if (!response.isSuccessful) {
                        return Outcome.Failed("接口返回 ${response.code}：${extractError(text)}")
                    }
                    val choice = JSONObject(text).optJSONArray("choices")?.optJSONObject(0)
                    val content = choice?.optJSONObject("message")?.optString("content", "") ?: ""
                    val finish = choice?.optString("finish_reason", "") ?: ""
                    if (content.isBlank()) return Outcome.Failed("接口返回空内容")
                    if (finish == "length") {
                        if (tokens >= 32768) return Outcome.Failed("输出被截断")
                        tokens = minOf(tokens * 2, 32768)
                        continue
                    }
                    return Outcome.Text(content)
                }
            } catch (e: Exception) {
                return Outcome.Failed("叙事请求失败：${e.message ?: e.javaClass.simpleName}")
            }
        }
        return Outcome.Failed("输出被截断")
    }

    private fun extractError(text: String): String =
        runCatching { JSONObject(text).optJSONObject("error")?.optString("message", "") ?: "" }
            .getOrDefault("")
            .ifBlank { text.take(120) }

    companion object {
        const val NOT_CONFIGURED = "尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名"
    }
}
