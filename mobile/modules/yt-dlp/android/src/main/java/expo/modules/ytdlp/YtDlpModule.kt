package expo.modules.ytdlp

import android.content.Context
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLException
import com.yausername.youtubedl_android.YoutubeDLRequest
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future

/**
 * yt-dlp on the phone (src/local/native/ytdlp.ts), through youtubedl-android: Python and yt-dlp run
 * as a child process, with the arguments JS builds (src/local/stores/youtube.ts). Each line yt-dlp
 * prints on stdout comes as an `onLine` event with the run's id; `cancel` kills the run's process.
 * Runs block threads of their own, never Expo's module queue.
 */
class YtDlpModule : Module() {
  private val workers: ExecutorService = Executors.newCachedThreadPool()
  private val running = ConcurrentHashMap.newKeySet<String>()
  private val cancelled = ConcurrentHashMap.newKeySet<String>()

  @Volatile private var ready: Future<*>? = null

  private fun context(): Context =
    appContext.reactContext?.applicationContext ?: throw IllegalStateException("The Android app context is unavailable.")

  // YoutubeDL.init unpacks Python into noBackupFilesDir the first time (and after an app update that
  // changes it), which takes seconds: it is started with the module, on a thread of its own.
  @Synchronized
  private fun initialize(): Future<*> {
    ready?.let { return it }
    val context = context()
    return workers.submit { YoutubeDL.getInstance().init(context) }.also { ready = it }
  }

  private fun awaitReady() {
    try {
      initialize().get()
    } catch (error: ExecutionException) {
      // Tried again on the next call.
      synchronized(this) { ready = null }
      throw error.cause ?: error
    }
  }

  override fun definition() = ModuleDefinition {
    Name("YtDlp")
    Events("onLine")

    OnCreate {
      try {
        initialize()
      } catch (_: Throwable) {
        // No context yet: the first call starts it.
      }
    }

    // Run yt-dlp with `arguments` then `url`. Resolves with its exit code and stderr (`error`), or
    // with `cancelled` once `cancel(runId)` stopped it; rejects only when yt-dlp couldn't be run.
    AsyncFunction("downloadAsync") { runId: String, url: String, arguments: List<String>, promise: Promise ->
      if (!running.add(runId)) {
        promise.reject("E_YTDLP_RUN_ID", "A yt-dlp run with the id $runId is already running.", null)
      } else {
        workers.execute { download(runId, url, arguments, promise) }
      }
    }

    Function("cancel") { runId: String ->
      if (running.contains(runId)) {
        cancelled.add(runId)
        YoutubeDL.getInstance().destroyProcessById(runId)
      }
    }

    // The yt-dlp the phone runs (`yt-dlp --version`), and the release tag of the last update, if any.
    AsyncFunction("versionAsync") { promise: Promise ->
      workers.execute {
        try {
          awaitReady()
          val request = YoutubeDLRequest(emptyList<String>())
          request.addOption("--version")
          val response = YoutubeDL.getInstance().execute(request, null, null)
          promise.resolve(mapOf("version" to response.out.trim(), "updated" to YoutubeDL.getInstance().version(context())))
        } catch (error: Throwable) {
          promise.reject("E_YTDLP_FAILED", error.message ?: error.javaClass.simpleName, error)
        }
      }
    }

    // Replace yt-dlp with the latest release of `channel` ("stable" or "nightly") from GitHub.
    // Resolves with "DONE" or "ALREADY_UP_TO_DATE".
    AsyncFunction("updateAsync") { channel: String, promise: Promise ->
      workers.execute {
        try {
          awaitReady()
          val updates = if (channel == "nightly") YoutubeDL.UpdateChannel.NIGHTLY else YoutubeDL.UpdateChannel.STABLE
          val status = YoutubeDL.getInstance().updateYoutubeDL(context(), updates)
          promise.resolve(status?.name ?: "ALREADY_UP_TO_DATE")
        } catch (error: Throwable) {
          promise.reject("E_YTDLP_UPDATE", error.message ?: error.javaClass.simpleName, error)
        }
      }
    }

    OnDestroy {
      for (runId in running.toList()) {
        cancelled.add(runId)
        YoutubeDL.getInstance().destroyProcessById(runId)
      }
      workers.shutdown()
    }
  }

  private fun download(runId: String, url: String, arguments: List<String>, promise: Promise) {
    try {
      awaitReady()
      if (cancelled.contains(runId)) {
        promise.resolve(mapOf("code" to -1, "cancelled" to true, "error" to ""))
        return
      }
      val request = YoutubeDLRequest(url)
      // yt-dlp's cache (YouTube's player code and its solved challenges), kept as on a computer;
      // without --cache-dir the library passes --no-cache-dir.
      request.addOption("--cache-dir", File(context().cacheDir, "yt-dlp").absolutePath)
      request.addCommands(arguments)
      val response = YoutubeDL.getInstance().execute(request, runId, false) { _: Float, _: Long, line: String ->
        // A cancel that came while the process was being started.
        if (cancelled.contains(runId)) YoutubeDL.getInstance().destroyProcessById(runId)
        sendEvent("onLine", mapOf("runId" to runId, "line" to line))
      }
      promise.resolve(mapOf("code" to response.exitCode, "cancelled" to cancelled.contains(runId), "error" to response.err))
    } catch (_: YoutubeDL.CanceledException) {
      promise.resolve(mapOf("code" to -1, "cancelled" to true, "error" to ""))
    } catch (error: YoutubeDLException) {
      // yt-dlp ended with an error: the exception's message is its stderr.
      promise.resolve(mapOf("code" to 1, "cancelled" to cancelled.contains(runId), "error" to (error.message ?: "")))
    } catch (error: Throwable) {
      promise.reject("E_YTDLP_FAILED", error.message ?: error.javaClass.simpleName, error)
    } finally {
      running.remove(runId)
      cancelled.remove(runId)
    }
  }
}
