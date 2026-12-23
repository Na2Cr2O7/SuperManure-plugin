package com.supermanure.android

import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import org.json.JSONObject
import java.io.Closeable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Owns the single QuickJS engine on a dedicated HandlerThread. All engine calls are
 * serialized; native host callbacks run on the same thread (no reentrancy into nativeCall).
 */
class EngineHost(
    private val kv: Store,
    private val secrets: ModelConfigStore,
    private val onNarrationRequested: () -> Unit,
) : Closeable {

    sealed interface Result<out T> {
        data class Ok<T>(val value: T) : Result<T>
        data class Err(val code: String, val message: String) : Result<Nothing>
    }

    data class NarrationJob(
        val eventId: Int,
        val systemPrompt: String,
        val userPrompt: String,
        val maxTokens: Int,
    )

    class EngineInitException(message: String) : RuntimeException(message)

    private val thread = HandlerThread("supermanure-engine").apply { start() }
    private val handler = Handler(thread.looper)
    @Volatile private var handle: Long = 0L
    @Volatile private var closed: Boolean = false
    @Volatile private var onTickerError: ((String) -> Unit)? = null

    private external fun nativeCreate(): Long
    private external fun nativeDestroy(handle: Long)
    private external fun nativeEval(handle: Long, source: ByteArray, filename: String): ByteArray?
    private external fun nativeCall(handle: Long, fn: String, argsJson: ByteArray): ByteArray?

    private val tickRunnable = object : Runnable {
        override fun run() {
            if (closed || handle == 0L) return
            val raw = nativeCall(handle, "tickNow", "[]".toByteArray(Charsets.UTF_8))
            val obj = raw?.let { runCatching { JSONObject(String(it, Charsets.UTF_8)) }.getOrNull() }
            if (obj?.optBoolean("ok") == true) {
                val delay = obj.optInt("data", 0)
                handler.postDelayed(this, if (delay > 0) delay.toLong() else 1000L)
            } else {
                val msg = obj?.optString("error", "tickNow 失败") ?: "tickNow 失败"
                Log.e(TAG, msg)
                onTickerError?.invoke(msg)
                handler.postDelayed(this, 1000L)
            }
        }
    }

    fun setTickerErrorHandler(handler: (String) -> Unit) {
        onTickerError = handler
    }

    fun init(engineBundle: ByteArray) {
        active = this
        runOnEngineBlocking {
            handle = nativeCreate()
            if (handle == 0L) throw EngineInitException("QuickJS runtime 创建失败")
            val eval = nativeEval(handle, engineBundle, "engine.js")
            checkEnvelope(eval, "引擎 bundle 加载失败")
            val health = nativeCall(handle, "handleApi", "[\"GET\",\"/api/status\",\"\"]".toByteArray(Charsets.UTF_8))
            checkEnvelope(health, "引擎健康检查失败")
        } ?: throw EngineInitException("引擎初始化超时")
    }

    fun handleApi(method: String, pathAndQuery: String, bodyText: String): String {
        val env = runOnEngineBlocking<String?> {
            val args = buildArgs(method, pathAndQuery, bodyText)
            nativeCall(handle, "handleApi", args)?.toString(Charsets.UTF_8)
                ?: errEnvelopeString("engine_error", "引擎无返回")
        }
        if (env == null) return errEnvelopeString("engine_timeout", "引擎执行超时")
        // Wake ticker so tps / paused changes take effect immediately.
        runOnEngine { scheduleTickerNow() }
        return env
    }

    fun startTicker() {
        runOnEngine {
            handler.removeCallbacks(tickRunnable)
            handler.post(tickRunnable)
        }
    }

    fun save() {
        runOnEngineBlocking {
            val body = "{\"action\":\"save\"}"
            val args = buildArgs("POST", "/api/action", body)
            nativeCall(handle, "handleApi", args)
        }
    }

    fun takeNarrationJob(): Result<NarrationJob?> {
        val env = runOnEngineBlocking<String?> {
            nativeCall(handle, "takeNarrationJob", "[]".toByteArray(Charsets.UTF_8))
                ?.toString(Charsets.UTF_8) ?: errEnvelopeString("engine_timeout", "引擎执行超时")
        } ?: return Result.Err("engine_timeout", "引擎执行超时")
        val obj = runCatching { JSONObject(env) }.getOrNull()
            ?: return Result.Err("engine_error", "takeNarrationJob 返回无效信封")
        if (!obj.optBoolean("ok")) return Result.Err(obj.optString("code", "engine_error"), obj.optString("error", "取叙事任务失败"))
        val data = obj.opt("data")
        if (data == null || data === JSONObject.NULL) return Result.Ok(null)
        val job = data as? JSONObject ?: return Result.Err("engine_error", "叙事任务格式错误")
        return Result.Ok(
            NarrationJob(
                eventId = job.optInt("eventId"),
                systemPrompt = job.optString("systemPrompt"),
                userPrompt = job.optString("userPrompt"),
                maxTokens = job.optInt("maxTokens", 1024),
            )
        )
    }

    fun completeNarration(eventId: Int, text: String): Result<Unit> {
        val args = "[$eventId,${JSONObject.quote(text)}]".toByteArray(Charsets.UTF_8)
        return callUnit("completeNarration", args)
    }

    fun failNarration(eventId: Int, message: String): Result<Unit> {
        val args = "[$eventId,${JSONObject.quote(message)}]".toByteArray(Charsets.UTF_8)
        return callUnit("failNarration", args)
    }

    private fun callUnit(fn: String, args: ByteArray): Result<Unit> {
        val env = runOnEngineBlocking<String?> {
            nativeCall(handle, fn, args)?.toString(Charsets.UTF_8) ?: errEnvelopeString("engine_timeout", "引擎执行超时")
        } ?: return Result.Err("engine_timeout", "引擎执行超时")
        val obj = runCatching { JSONObject(env) }.getOrNull()
            ?: return Result.Err("engine_error", "$fn 返回无效信封")
        return if (obj.optBoolean("ok")) Result.Ok(Unit)
        else Result.Err(obj.optString("code", "engine_error"), obj.optString("error", "$fn 失败"))
    }

    override fun close() {
        closed = true
        runOnEngineBlocking(2000) {
            handler.removeCallbacksAndMessages(null)
            if (handle != 0L) {
                try {
                    val args = buildArgs("POST", "/api/action", "{\"action\":\"save\"}")
                    nativeCall(handle, "handleApi", args)
                } catch (e: Exception) {
                    Log.w(TAG, "关闭前存档失败", e)
                }
                nativeDestroy(handle)
                handle = 0L
            }
        }
        if (active === this) active = null
        thread.quitSafely()
    }

    private fun scheduleTickerNow() {
        if (closed) return
        handler.removeCallbacks(tickRunnable)
        handler.post(tickRunnable)
    }

    private fun checkEnvelope(raw: ByteArray?, context: String) {
        val text = raw?.toString(Charsets.UTF_8) ?: throw EngineInitException("$context: 引擎无返回")
        val obj = runCatching { JSONObject(text) }.getOrNull()
            ?: throw EngineInitException("$context: 无效信封")
        if (!obj.optBoolean("ok")) {
            throw EngineInitException("$context: ${obj.optString("code")} ${obj.optString("error")}")
        }
    }

    private fun <T> runOnEngineBlocking(timeoutMs: Long = 3000, block: () -> T): T? {
        if (Looper.myLooper() == thread.looper) return block()
        val latch = CountDownLatch(1)
        var result: T? = null
        var error: Throwable? = null
        handler.post {
            try {
                result = block()
            } catch (t: Throwable) {
                error = t
            } finally {
                latch.countDown()
            }
        }
        if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) return null
        error?.let { throw it }
        return result
    }

    private fun runOnEngine(block: () -> Unit) {
        if (Looper.myLooper() == thread.looper) {
            block()
        } else {
            handler.post(block)
        }
    }

    companion object {
        private const val TAG = "supermanure-engine"
        @Volatile private var active: EngineHost? = null

        init {
            System.loadLibrary("supermanure-jni")
        }

        @JvmStatic
        fun dispatchHost(name: String, argsJson: ByteArray): ByteArray {
            val host = active ?: return errEnvelope("host_error", "引擎未初始化")
            if (Looper.myLooper() != host.thread.looper) {
                return errEnvelope("host_error", "宿主回调不在引擎线程")
            }
            return try {
                val args = JSONObject(String(argsJson, Charsets.UTF_8))
                when (name) {
                    "getKV" -> okEnvelope(host.kv.get(args.getString("key")))
                    "setKV" -> {
                        host.kv.set(args.getString("key"), args.getString("value"))
                        okEnvelope(true)
                    }
                    "getSecret" -> okEnvelope(host.secrets.getSecret(args.getString("key")))
                    "setSecret" -> {
                        host.secrets.setSecret(args.getString("key"), args.getString("value"))
                        okEnvelope(true)
                    }
                    "narrationRequested" -> {
                        host.onNarrationRequested()
                        okEnvelope(true)
                    }
                    "log" -> {
                        val level = args.optString("level", "info")
                        val message = args.optString("message", "")
                        when (level) {
                            "error" -> Log.e(TAG, message)
                            "warn" -> Log.w(TAG, message)
                            else -> Log.i(TAG, message)
                        }
                        okEnvelope(true)
                    }
                    else -> errEnvelope("host_error", "未知宿主函数: $name")
                }
            } catch (e: Exception) {
                Log.e(TAG, "宿主回调失败: $name", e)
                errEnvelope("host_error", e.message ?: "宿主回调失败")
            }
        }

        private fun okEnvelope(data: Any?): ByteArray =
            JSONObject().put("ok", true).put("data", data ?: JSONObject.NULL)
                .toString().toByteArray(Charsets.UTF_8)

        private fun errEnvelope(code: String, message: String): ByteArray =
            errEnvelopeString(code, message).toByteArray(Charsets.UTF_8)

        private fun errEnvelopeString(code: String, message: String): String =
            JSONObject().put("ok", false).put("code", code).put("error", message).toString()

        private fun buildArgs(method: String, pathAndQuery: String, bodyText: String): ByteArray {
            val arr = org.json.JSONArray()
            arr.put(method).put(pathAndQuery).put(bodyText)
            return arr.toString().toByteArray(Charsets.UTF_8)
        }
    }
}
