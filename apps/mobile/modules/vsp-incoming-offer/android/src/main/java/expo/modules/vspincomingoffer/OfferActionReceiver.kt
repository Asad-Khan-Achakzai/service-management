package expo.modules.vspincomingoffer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class OfferActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val assignmentId = intent.getStringExtra("assignmentId") ?: return
    IncomingOfferAlerts.stop(context, assignmentId)
  }
}
