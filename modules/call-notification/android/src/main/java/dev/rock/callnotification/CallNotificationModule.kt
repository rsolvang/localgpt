package dev.rock.callnotification

import android.content.Intent
import android.util.Log
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/** JS side of the call notification: start/update and stop [CallService], and relay its End call button. */
class CallNotificationModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("CallNotification")
    Events("onEndCall")

    OnCreate { current = WeakReference(this@CallNotificationModule) }
    // JS reloaded or the app is tearing down: nobody is left to end the call, so drop the notification.
    OnDestroy { stop() }

    /** Shows the notification, or updates its text when already showing. Needs RECORD_AUDIO granted (Android 14+). */
    Function("start") { title: String, text: String ->
      val ctx = appContext.reactContext ?: return@Function
      try {
        ContextCompat.startForegroundService(ctx, Intent(ctx, CallService::class.java).putExtra("title", title).putExtra("text", text))
      } catch (e: Exception) {
        Log.w("CallNotification", "Couldn't start the call service", e)
      }
    }

    Function("stop") { stop() }
  }

  private fun stop() {
    val ctx = appContext.reactContext ?: return
    ctx.stopService(Intent(ctx, CallService::class.java))
  }

  companion object {
    private var current: WeakReference<CallNotificationModule>? = null

    fun endCall() {
      current?.get()?.sendEvent("onEndCall")
    }
  }
}
