package expo.modules.vspincomingoffer

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

object IncomingOfferAlerts {
  const val CHANNEL = "vsp-incoming-service-v1"

  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val sound = Uri.parse("android.resource://${context.packageName}/raw/incoming_service")
    val channel = NotificationChannel(CHANNEL, "Incoming service", NotificationManager.IMPORTANCE_MAX).apply {
      description = "Urgent service offers"
      setSound(sound, AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
      enableVibration(true)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  fun show(context: Context, offer: OfferPayload) {
    if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
    ensureChannel(context)
    val open = activityIntent(context, offer, null)
    val builder = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(context.applicationInfo.icon)
      .setContentTitle("Incoming service assignment")
      .setContentText("${offer.reference} · ${offer.category}")
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setOngoing(true)
      .setAutoCancel(false)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(open)
      .addAction(0, "Accept", activityIntent(context, offer, "accept"))
      .addAction(0, "Reject", activityIntent(context, offer, "reject"))
      .setSound(Uri.parse("android.resource://${context.packageName}/raw/incoming_service"))
    if (offer.expiresAt > 0) builder.setTimeoutAfter((offer.expiresAt - System.currentTimeMillis()).coerceAtLeast(1_000))
    val manager = context.getSystemService(NotificationManager::class.java)
    val fullScreenAllowed = Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()
    if (fullScreenAllowed) {
      builder.setFullScreenIntent(activityIntent(context, offer, null), true)
    }
    val notification = builder.build()
    notification.flags = notification.flags or Notification.FLAG_INSISTENT or Notification.FLAG_NO_CLEAR
    NotificationManagerCompat.from(context).notify(offer.assignmentId.hashCode(), notification)
  }

  fun stop(context: Context, assignmentId: String) {
    OfferStore.close(context, assignmentId)
    NotificationManagerCompat.from(context).cancel(assignmentId.hashCode())
  }

  private fun activityIntent(context: Context, offer: OfferPayload, action: String?): PendingIntent {
    val intent = Intent(context, IncomingOfferActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("assignmentId", offer.assignmentId)
      putExtra("reference", offer.reference)
      putExtra("category", offer.category)
      putExtra("expiresAt", offer.expiresAt)
      putExtra("action", action)
      putExtra("test", offer.kind == "offer_test")
    }
    return PendingIntent.getActivity(context, (offer.assignmentId + (action ?: "")).hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
