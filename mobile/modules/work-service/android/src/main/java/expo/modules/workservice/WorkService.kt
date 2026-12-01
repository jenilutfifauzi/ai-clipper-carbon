package expo.modules.workservice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log

private const val TAG = "WorkService"
private const val CHANNEL_ID = "work"
private const val NOTIFICATION_ID = 0x574B
private const val WAKE_LOCK_TAG = "AiClipperCarbon:work"
// A safety net: the wake lock is released with the service, and at the latest after this long.
private const val WAKE_LOCK_MS = 8L * 60 * 60 * 1000

/** What the notification shows: a title ("Transcribing · 42%"), a line under it, and the bar. */
internal data class WorkContent(val title: String, val text: String?, val percent: Int?)

/**
 * The foreground service that keeps the app's process, and so its JavaScript, running while long
 * work goes on with the screen off or the app in the background (src/local/native/work.ts). It holds
 * a partial wake lock and shows an ongoing, silent notification of the work; a tap opens the app.
 * Started and stopped by WorkServiceModule; it never restarts itself (START_NOT_STICKY): the work
 * lives in the JavaScript, which a killed process has lost.
 *
 * Its state is shared with the module's JS-thread calls under [lock].
 */
class WorkService : Service() {
  companion object {
    private val lock = Any()
    private val main = Handler(Looper.getMainLooper())

    private var content = WorkContent("Working", null, null)
    private var instance: WorkService? = null
    // startForegroundService was called and onStartCommand hasn't run yet.
    private var starting = false
    // A stop asked for while starting, or one posted and not yet carried out.
    private var stopWanted = false

    /** Told when Android 15+ stops the service at its time limit. */
    @Volatile internal var timeoutListener: (() -> Unit)? = null

    /** Start the service showing [shown], or show it if the service runs. False when Android refuses. */
    internal fun start(context: Context, shown: WorkContent): Boolean {
      synchronized(lock) {
        content = shown
        stopWanted = false
        val running = instance
        if (running != null && running.foreground) {
          running.show(shown)
          return true
        }
        if (starting) return true
        val intent = Intent(context, WorkService::class.java)
        return try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent) else context.startService(intent)
          starting = true
          true
        } catch (error: Exception) {
          // ForegroundServiceStartNotAllowedException (Android 12+, the app in the background),
          // IllegalStateException (Android 8–11, likewise) or a SecurityException.
          Log.w(TAG, "The work service couldn't be started", error)
          false
        }
      }
    }

    internal fun update(shown: WorkContent) {
      synchronized(lock) {
        content = shown
        val running = instance
        if (running != null && running.foreground) running.show(shown)
      }
    }

    internal fun stop() {
      synchronized(lock) {
        stopWanted = true
        val running = instance
        // While starting, onStartCommand stops it once it is in the foreground: a service started
        // with startForegroundService and stopped before startForeground crashes the app.
        if (running == null || !running.foreground) return
      }
      main.post {
        synchronized(lock) {
          // A start since the stop was asked for keeps it.
          if (stopWanted) instance?.finish()
        }
      }
    }
  }

  private var foreground = false
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    synchronized(lock) { instance = this }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    synchronized(lock) {
      starting = false
      if (!foreground) {
        try {
          startInForeground(notification(content))
          foreground = true
        } catch (error: Exception) {
          Log.w(TAG, "The work service couldn't go into the foreground", error)
          stopSelf()
          return START_NOT_STICKY
        }
        holdWakeLock()
      }
      if (stopWanted) finish()
    }
    return START_NOT_STICKY
  }

  // Android 15+: the service's type has run its time in the background (6 hours a day for
  // mediaProcessing and dataSync). It must stop within seconds; the work goes on while the process
  // lives, and the JavaScript is told, so that it starts the service again with the next work.
  override fun onTimeout(startId: Int, fgsType: Int) {
    Log.w(TAG, "The work service reached its time limit (type $fgsType)")
    synchronized(lock) { finish() }
    timeoutListener?.invoke()
  }

  override fun onDestroy() {
    synchronized(lock) {
      foreground = false
      if (instance === this) instance = null
      releaseWakeLock()
    }
    super.onDestroy()
  }

  private fun finish() {
    if (foreground) {
      foreground = false
      stopForeground(STOP_FOREGROUND_REMOVE)
    }
    releaseWakeLock()
    stopSelf()
  }

  private fun startInForeground(notification: Notification) {
    when {
      Build.VERSION.SDK_INT >= 35 -> startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING)
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else -> startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun show(shown: WorkContent) {
    try {
      getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification(shown))
    } catch (error: Exception) {
      Log.w(TAG, "The work notification couldn't be updated", error)
    }
  }

  private fun holdWakeLock() {
    if (wakeLock?.isHeld == true) return
    val power = getSystemService(Context.POWER_SERVICE) as PowerManager
    wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG).apply {
      setReferenceCounted(false)
      acquire(WAKE_LOCK_MS)
    }
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
  }

  private fun notification(shown: WorkContent): Notification {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      makeChannel()
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
    }
    builder
      .setSmallIcon(R.drawable.work_service_notification)
      .setContentTitle(shown.title)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)
      .setLocalOnly(true)
      .setCategory(Notification.CATEGORY_PROGRESS)
    if (shown.text != null) builder.setContentText(shown.text)
    if (shown.percent != null) builder.setProgress(100, shown.percent.coerceIn(0, 100), false) else builder.setProgress(0, 0, true)
    openApp()?.let { builder.setContentIntent(it) }
    // Shown at once rather than after Android 12's 10-second delay.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
    return builder.build()
  }

  // The channel, low importance: no sound, no heads-up, in the shade only. Made on first use.
  private fun makeChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(CHANNEL_ID, "Work in progress", NotificationManager.IMPORTANCE_LOW).apply {
      description = "Transcribing, analyzing, rendering and downloads while the app is in the background"
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  // The app, brought back as it was left (its launcher intent).
  private fun openApp(): PendingIntent? {
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: return null
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }
}
