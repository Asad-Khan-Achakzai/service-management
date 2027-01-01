package expo.modules.vspincomingoffer

import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class VspFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val offer = readOffer(remoteMessage)
    if (offer == null) {
      super.onMessageReceived(remoteMessage)
      return
    }
    if (!OfferStore.rememberSeq(this, offer.assignmentId, offer.seq) || OfferStore.isClosed(this, offer.assignmentId)) return
    if (offer.action == "stop" || (offer.expiresAt > 0 && offer.expiresAt <= System.currentTimeMillis())) {
      IncomingOfferAlerts.stop(this, offer.assignmentId)
      report(offer, shown = false)
      return
    }
    if (offer.action != "ring") {
      super.onMessageReceived(remoteMessage)
      return
    }
    IncomingOfferAlerts.show(this, offer)
    report(offer, shown = true)
  }

  private fun report(offer: OfferPayload, shown: Boolean) {
    val device = offer.receiptDevice ?: return
    val secret = offer.receiptSecret ?: return
    val base = OfferStore.apiBase(this)
    if (base.isBlank()) return
    thread {
      runCatching {
        val connection = (URL("$base/push/offer-receipts").openConnection() as HttpURLConnection).apply {
          requestMethod = "POST"
          doOutput = true
          setRequestProperty("Content-Type", "application/json")
          connectTimeout = 8000
          readTimeout = 8000
        }
        val body = JSONObject()
          .put("assignmentId", offer.assignmentId)
          .put("deviceId", device)
          .put("secret", secret)
          .put("shown", shown)
          .toString()
        connection.outputStream.use { it.write(body.toByteArray()) }
        connection.inputStream.close()
        connection.disconnect()
      }
    }
  }
}
