package expo.modules.vspincomingoffer

import android.content.Context

object OfferStore {
  private const val PREFS = "vsp_incoming_offer"
  private const val CLOSED = "closed"
  private const val SEQ = "seq"
  private const val API = "api"

  fun apiBase(context: Context): String = prefs(context).getString(API, "") ?: ""

  fun setApiBase(context: Context, url: String) {
    prefs(context).edit().putString(API, url.trimEnd('/')).apply()
  }

  fun rememberSeq(context: Context, assignmentId: String, seq: Int): Boolean {
    val key = "$SEQ:$assignmentId"
    val previous = prefs(context).getInt(key, -1)
    if (seq < previous) return false
    prefs(context).edit().putInt(key, seq).apply()
    return true
  }

  fun close(context: Context, assignmentId: String) {
    val next = closed(context).toMutableSet()
    next.add(assignmentId)
    prefs(context).edit().putStringSet(CLOSED, next.toList().takeLast(40).toSet()).apply()
  }

  fun isClosed(context: Context, assignmentId: String): Boolean = closed(context).contains(assignmentId)

  private fun closed(context: Context): Set<String> = prefs(context).getStringSet(CLOSED, emptySet()) ?: emptySet()

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
