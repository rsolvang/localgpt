package dev.rock.callnotification

import android.app.Notification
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

private const val CHANNEL = "call"
private const val ID = 4201
private const val ACTION_END = "dev.rock.callnotification.END"

/**
 * Ongoing "in a call" notification with an End call button. A microphone foreground service, so the
 * mic also keeps working while the app is in the background.
 */
class CallService : Service() {
  private var foreground = false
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
  private val since = System.currentTimeMillis()

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_END) {
      CallNotificationModule.endCall() // JS hangs up the way the in-app button does, then calls stop()
      stopSelf() // and if JS is gone, the notification still goes away
      return START_NOT_STICKY
    }
    val n = build(intent?.getStringExtra("title") ?: "Call", intent?.getStringExtra("text") ?: "")
    if (foreground) {
      getSystemService(NotificationManager::class.java).notify(ID, n)
    } else {
      try {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        ServiceCompat.startForeground(this, ID, n, type)
        keepTimersRunning()
        foreground = true
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "localGPT:call").apply { acquire(6 * 60 * 60 * 1000L) }
      } catch (e: Exception) {
        Log.w("CallNotification", "Couldn't start the call foreground service", e)
        stopSelf()
      }
    }
    return START_NOT_STICKY
  }

  // swiped away from recents: the call is over
  override fun onTaskRemoved(rootIntent: Intent?) {
    stopSelf()
  }

  override fun onDestroy() {
    taskId?.let { id -> runtime?.let { if (it.isTaskRunning(id)) it.finishTask(id) } }
    taskId = null
    runtime = null
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private fun build(title: String, text: String): Notification {
    val nm = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
      nm.createNotificationChannel(NotificationChannel(CHANNEL, "Calls", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    // the call screen is still on top of the stack, so bringing the task forward returns to it
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let { PendingIntent.getActivity(this, 0, it, flags) }
    val end = PendingIntent.getService(this, 1, Intent(this, CallService::class.java).setAction(ACTION_END), flags)
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_phone_call)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .addAction(android.R.drawable.ic_menu_close_clear_cancel, "End call", end)
      .setOngoing(true)
      .setSilent(true)
      .setWhen(since)
      .setUsesChronometer(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }
}
