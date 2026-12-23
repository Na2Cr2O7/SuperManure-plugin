package com.supermanure.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Binder
import android.os.Build
import android.os.IBinder
import android.util.Log
import org.json.JSONObject
import java.io.File

/** specialUse foreground service holding the QuickJS engine, ticker, and narration pump. */
class SuperManureService : Service() {

    private val binder = LocalBinder()
    @Volatile var host: EngineHost? = null
        private set
    @Volatile var bridge: ApiBridge? = null
        private set
    @Volatile var errorMessage: String? = null
        private set

    private var secrets: ModelConfigStore? = null
    private var pumpThread: Thread? = null
    private val pumpLock = java.lang.Object()
    @Volatile private var narrationPending = false
    @Volatile private var pumpStop = false

    inner class LocalBinder : Binder() {
        fun service(): SuperManureService = this@SuperManureService
    }

    override fun onBind(intent: Intent?): IBinder = binder

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIFICATION_ID, buildNotification(null), foregroundType())
        try {
            val kv = Store(File(filesDir, "store"))
            val secretStore = ModelConfigStore(filesDir)
            secrets = secretStore
            val engine = EngineHost(kv, secretStore, onNarrationRequested = {
                synchronized(pumpLock) {
                    narrationPending = true
                    pumpLock.notifyAll()
                }
            })
            engine.setTickerErrorHandler { msg -> Log.e(TAG, "Ticker: $msg") }
            engine.init(readEngineBundle())
            host = engine
            bridge = ApiBridge(engine)
            engine.startTicker()
            startNarrationPump()
        } catch (e: Exception) {
            Log.e(TAG, "引擎启动失败", e)
            errorMessage = e.message ?: "引擎启动失败"
            val nm = getSystemService(NotificationManager::class.java)
            nm.notify(NOTIFICATION_ID, buildNotification(errorMessage))
            stopSelf()
        }
    }

    private fun readEngineBundle(): ByteArray {
        val manager = JSONObject(assets.open("engine/manifest.json").use { it.readBytes().toString(Charsets.UTF_8) })
        val name = manager.optString("engine", "engine.js")
        return assets.open("engine/$name").use { it.readBytes() }
    }

    private fun startNarrationPump() {
        pumpStop = false
        val thread = Thread({
            val client = NarrationClient()
            while (!pumpStop) {
                synchronized(pumpLock) {
                    while (!narrationPending && !pumpStop) pumpLock.wait()
                    narrationPending = false
                }
                if (pumpStop) break
                val engine = host ?: break
                try {
                    var job = engine.takeNarrationJob()
                    while (job is EngineHost.Result.Ok && job.value != null) {
                        val current = job.value
                        val config = secrets?.load() ?: ModelConfigStore.Config()
                        val outcome = client.generate(
                            config,
                            current.systemPrompt,
                            current.userPrompt,
                            current.maxTokens,
                        )
                        when (outcome) {
                            is NarrationClient.Outcome.Text -> engine.completeNarration(current.eventId, outcome.value)
                            is NarrationClient.Outcome.Failed -> engine.failNarration(current.eventId, outcome.message)
                        }
                        job = engine.takeNarrationJob()
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "叙事泵异常", e)
                }
            }
        }, "supermanure-narration").apply { isDaemon = true }
        pumpThread = thread
        thread.start()
    }

    override fun onDestroy() {
        pumpStop = true
        synchronized(pumpLock) { pumpLock.notifyAll() }
        pumpThread?.join(1000)
        host?.close()
        host = null
        bridge = null
        super.onDestroy()
    }

    private fun foregroundType(): Int =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0

    private fun buildNotification(error: String?): Notification {
        val channelId = "supermanure-engine"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(channelId, "超级肥料引擎", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val pi = PendingIntent.getActivity(this, 0, intent, flags)
        return Notification.Builder(this, channelId)
            .setContentTitle(if (error == null) "超级肥料正在运行" else "超级肥料引擎启动失败")
            .setContentText(error ?: "后台持续推进模拟")
            .setSmallIcon(android.R.drawable.ic_menu_compass)
            .setContentIntent(pi)
            .setOngoing(true)
            .setPriority(Notification.PRIORITY_LOW)
            .build()
    }

    companion object {
        private const val TAG = "supermanure-service"
        private const val NOTIFICATION_ID = 20261223

        fun start(context: Context) {
            val intent = Intent(context, SuperManureService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }
    }
}
