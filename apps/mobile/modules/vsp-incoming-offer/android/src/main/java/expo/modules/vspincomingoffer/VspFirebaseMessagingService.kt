package expo.modules.vspincomingoffer

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Replaces Expo's messaging service so incoming-offer payloads can ring while the
 * app is backgrounded or killed. Non-offer messages, token refresh, and deleted
 * messages stay on Expo's Firebase delegate.
 *
 * This extends [FirebaseMessagingService] directly. Extending Expo's Kotlin
 * service from this local module left release lint unable to see the chain up
 * to [android.app.Service].
 */
class VspFirebaseMessagingService : FirebaseMessagingService() {
  private val firebaseMessagingDelegate by lazy { FirebaseMessagingDelegate(this) }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val offer = readOffer(remoteMessage)
    if (offer == null) {
      firebaseMessagingDelegate.onMessageReceived(remoteMessage)
      return
    }
    if (!OfferStore.rememberSeq(this, offer.assignmentId, offer.seq) || OfferStore.isClosed(this, offer.assignmentId)) return
    if (offer.action == "stop" || (offer.expiresAt > 0 && offer.expiresAt <= System.currentTimeMillis())) {
      IncomingOfferAlerts.stop(this, offer.assignmentId)
      report(offer, shown = false)
      return
    }
    if (offer.action != "ring") {
      firebaseMessagingDelegate.onMessageReceived(remoteMessage)
      return
    }
    IncomingOfferAlerts.show(this, offer)
    report(offer, shown = true)
  }

  override fun onNewToken(token: String) {
    firebaseMessagingDelegate.onNewToken(token)
  }

  override fun onDeletedMessages() {
    firebaseMessagingDelegate.onDeletedMessages()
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
