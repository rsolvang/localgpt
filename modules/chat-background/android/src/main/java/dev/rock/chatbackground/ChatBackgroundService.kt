package dev.rock.chatbackground

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/** Protects the existing JS turn and network connection; never starts or replays a generation. */
class ChatBackgroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private var runtime: HeadlessJsTaskContext? = null
  private var taskId: Int? = null

  private fun keepTimersRunning() {
    if (taskId != null) return
    // A service starts from the existing Expo runtime; never create/replay an app session here.
    val context = (application as ReactApplication).reactHost?.currentReactContext
      ?: error("React runtime unavailable")
    val tasks = HeadlessJsTaskContext.getInstance(context)
    runtime = tasks
    taskId = tasks.startTask(HeadlessJsTaskConfig("localGPTBackgroundWork", Arguments.createMap(), 0, true))
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, "Active work", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
    val notification = NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.stat_notify_sync)
      .setContentTitle(intent?.getStringExtra("title") ?: "Finishing activity")
      .setContentText("localGPT is working in the background")
      .setContentIntent(open)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
    try {
      val kinds = intent?.getIntExtra("kinds", 1) ?: 1
      var type = 0
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        if (kinds and 1 != 0) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        if (kinds and 2 != 0) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && kinds and 4 != 0) {
        type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
      }
      ServiceCompat.startForeground(this, ID, notification, type)
      keepTimersRunning()
      if (wakeLock?.isHeld != true) {
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "localGPT:response").apply {
          // Bound battery usage even if JS cannot clean up. Normal completion releases immediately.
          acquire(30 * 60 * 1000L)
        }
      }
    } catch (e: Exception) {
      Log.w("ChatBackground", "Could not protect the active response", e)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }

  override fun onTaskRemoved(rootIntent: Intent?) { stopSelf() }

  override fun onDestroy() {
    taskId?.let { id -> runtime?.let { if (it.isTaskRunning(id)) it.finishTask(id) } }
    taskId = null
    runtime = null
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL = "chat-responses"
    private const val ID = 4202
  }
}
