package expo.modules.vspincomingoffer

import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject

data class OfferPayload(
  val kind: String,
  val action: String,
  val assignmentId: String,
  val seq: Int,
  val reference: String,
  val category: String,
  val expiresAt: Long,
  val receiptDevice: String?,
  val receiptSecret: String?
)

fun readOffer(message: RemoteMessage): OfferPayload? {
  val data = message.data
  val json = data["body"]?.let { runCatching { JSONObject(it) }.getOrNull() }
  fun text(key: String) = json?.optString(key)?.takeIf { it.isNotBlank() } ?: data[key]
  fun number(key: String) = json?.optLong(key)?.takeIf { it != 0L } ?: data[key]?.toLongOrNull() ?: 0L
  val kind = text("kind") ?: return null
  if (kind != "offer" && kind != "offer_test") return null
  val assignmentId = text("assignmentId") ?: return null
  return OfferPayload(
    kind = kind,
    action = text("action") ?: "",
    assignmentId = assignmentId,
    seq = number("seq").toInt(),
    reference = text("reference") ?: "Service",
    category = text("category") ?: "",
    expiresAt = number("expiresAt"),
    receiptDevice = text("receiptDevice"),
    receiptSecret = text("receiptSecret")
  )
}
