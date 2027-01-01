package expo.modules.vspincomingoffer

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class VspIncomingOfferModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VspIncomingOffer")

    Function("canUseFullScreenIntent") {
      val context = appContext.reactContext ?: return@Function true
      if (Build.VERSION.SDK_INT < 34) return@Function true
      context.getSystemService(android.app.NotificationManager::class.java).canUseFullScreenIntent()
    }

    Function("openFullScreenSettings") {
      val context = appContext.reactContext
      if (context != null && Build.VERSION.SDK_INT >= 34) {
        val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
          data = Uri.parse("package:${context.packageName}")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
      }
      null
    }

    Function("stopOffer") { assignmentId: String ->
      appContext.reactContext?.let { IncomingOfferAlerts.stop(it, assignmentId) }
      null
    }

    Function("setApiBase") { url: String ->
      appContext.reactContext?.let { OfferStore.setApiBase(it, url) }
      null
    }
  }
}
