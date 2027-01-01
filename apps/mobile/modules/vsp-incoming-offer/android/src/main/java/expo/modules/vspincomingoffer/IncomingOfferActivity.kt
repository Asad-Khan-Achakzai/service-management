package expo.modules.vspincomingoffer

import android.app.Activity
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class IncomingOfferActivity : Activity() {
  private var player: MediaPlayer? = null
  private val handler = Handler(Looper.getMainLooper())

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val assignmentId = intent.getStringExtra("assignmentId").orEmpty()
    val reference = intent.getStringExtra("reference").orEmpty()
    val category = intent.getStringExtra("category").orEmpty()
    val expiresAt = intent.getLongExtra("expiresAt", 0L)
    val action = intent.getStringExtra("action")
    if (assignmentId.isBlank() || OfferStore.isClosed(this, assignmentId) || (expiresAt > 0 && expiresAt <= System.currentTimeMillis())) {
      finish()
      return
    }

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(48, 96, 48, 48)
    }
    val title = TextView(this).apply { text = "Incoming service assignment"; textSize = 22f }
    val detail = TextView(this).apply { text = "$reference\n$category"; textSize = 18f }
    val countdown = TextView(this).apply { textSize = 18f }
    val accept = Button(this).apply { text = "Accept" }
    val reject = Button(this).apply { text = "Reject" }
    root.addView(title)
    root.addView(detail)
    root.addView(countdown)
    root.addView(accept)
    root.addView(reject)
    setContentView(root)

    fun openApp(next: String?) {
      stopRinging()
      val launch = packageManager.getLaunchIntentForPackage(packageName) ?: Intent()
      launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
      launch.data = Uri.parse("vsp://offer/$assignmentId" + if (next.isNullOrBlank()) "" else "?action=$next")
      startActivity(launch)
      finish()
    }

    accept.setOnClickListener { openApp("accept") }
    reject.setOnClickListener { openApp("reject") }
    if (action == "accept" || action == "reject") openApp(action)

    startRinging()
    val tick = object : Runnable {
      override fun run() {
        val left = ((expiresAt - System.currentTimeMillis()) / 1000).coerceAtLeast(0)
        countdown.text = if (expiresAt > 0) "${left / 60}:${(left % 60).toString().padStart(2, '0')} left" else ""
        if (expiresAt > 0 && left <= 0L) {
          IncomingOfferAlerts.stop(this@IncomingOfferActivity, assignmentId)
          finish()
          return
        }
        handler.postDelayed(this, 1000)
      }
    }
    handler.post(tick)
  }

  override fun onDestroy() {
    handler.removeCallbacksAndMessages(null)
    stopRinging()
    super.onDestroy()
  }

  private fun startRinging() {
    val audio = getSystemService(AUDIO_SERVICE) as AudioManager
    if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL) return
    val sound = Uri.parse("android.resource://$packageName/raw/incoming_service")
    player = MediaPlayer().apply {
      setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build())
      setDataSource(this@IncomingOfferActivity, sound)
      isLooping = true
      prepare()
      start()
    }
  }

  private fun stopRinging() {
    player?.stop()
    player?.release()
    player = null
  }
}
