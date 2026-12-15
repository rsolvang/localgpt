package dev.rock.chatbackground

import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ChatBackgroundModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ChatBackground")
    OnDestroy { stop() }
    Function("start") { kinds: Int, title: String ->
      val ctx = appContext.reactContext ?: error("React context unavailable")
      // A fast request can stop before onStartCommand. Start normally from the visible app
      // and let the service promote itself when delivered, so cancellation is safe.
      ctx.startService(Intent(ctx, ChatBackgroundService::class.java).putExtra("kinds", kinds).putExtra("title", title))
    }
    Function("stop") { stop() }
  }

  private fun stop() {
    val ctx = appContext.reactContext ?: return
    ctx.stopService(Intent(ctx, ChatBackgroundService::class.java))
  }
}
