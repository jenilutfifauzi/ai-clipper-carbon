package expo.modules.ffmpegrunner

import android.net.Uri
import android.os.Build
import com.arthenica.ffmpegkit.AbiDetect
import com.arthenica.ffmpegkit.FFmpegKit
import com.arthenica.ffmpegkit.FFmpegKitConfig
import com.arthenica.ffmpegkit.FFmpegSession
import com.arthenica.ffmpegkit.FFmpegSessionCompleteCallback
import com.arthenica.ffmpegkit.FFprobeKit
import com.arthenica.ffmpegkit.FFprobeSessionCompleteCallback
import com.arthenica.ffmpegkit.Level
import com.arthenica.ffmpegkit.Session
import com.arthenica.ffmpegkit.SessionState
import com.arthenica.ffmpegkit.Statistics
import com.arthenica.ffmpegkit.StatisticsCallback
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** What ffmpeg answers when it is cancelled (FFmpegKit's ReturnCode.CANCEL). */
private const val CANCELLED = 255

/** The last characters of an ffmpeg run's log kept for its result, as the backend keeps stderr's tail. */
private const val LOG_TAIL_CHARS = 32_000

/** How long a finished session's last log lines are waited for. */
private const val LOG_WAIT_MS = 5_000

/**
 * Sessions FFmpegKit remembers. Logs and statistics reach only a remembered session, and the
 * default (10) would forget a long render once ten probes had run beside it.
 */
private const val SESSION_HISTORY = 64

/**
 * An ffmpeg run asked for by JS, known by the id JS gave it: an FFmpegKit session, or, on a 32-bit
 * phone (`subprocess`), a process of the bundled ffmpeg.
 */
private class Run(val promise: Promise, val subprocess: Boolean) {
  val settled = AtomicBoolean(false)
  @Volatile var session: FFmpegSession? = null
  @Volatile var process: Process? = null
  @Volatile var cancelRequested = false
}

/**
 * The phone's ffmpeg and ffprobe (src/local/native/ffmpeg.ts): the argument lists the backend runs
 * as subprocesses, run in-process by FFmpegKit, or, on a 32-bit phone, which FFmpegKit isn't built
 * for, as subprocesses of the bundled ffmpeg (BundledFfmpeg). A run's statistics come as
 * `onStatistics` events with the run's id; `cancel` stops it, and it then resolves with code 255.
 */
class FfmpegRunnerModule : Module() {
  private val runs = ConcurrentHashMap<String, Run>()

  /** The threads that wait for the bundled ffmpeg's processes. */
  private val workers = Executors.newCachedThreadPool()

  /** A 32-bit phone's ffmpeg; null on the others, which run FFmpegKit. */
  private val bundled: BundledFfmpeg? by lazy { appContext.reactContext?.let { BundledFfmpeg.find(it) } }
  @Volatile private var bundledVersion = ""

  // Null when ffmpeg can be run, else why not. The bundled ffmpeg is unpacked and started once.
  // FFmpegKit loads its native libraries when FFmpegKitConfig is first touched, and doesn't on an
  // ABI it isn't built for.
  private val unavailable: String? by lazy {
    val own = bundled
    if (own != null) {
      try {
        bundledVersion = own.version()
        null
      } catch (error: Throwable) {
        "ffmpeg couldn't be started on this phone (${Build.SUPPORTED_ABIS.joinToString()}): " +
          (error.message ?: error.javaClass.simpleName)
      }
    } else try {
      FFmpegKitConfig.setSessionHistorySize(SESSION_HISTORY)
      FFmpegKitConfig.getFFmpegVersion()
      null
    } catch (error: Throwable) {
      // A phone whose Android is 32-bit (some Samsung A-series, on a 64-bit chip) and whose APK came
      // without the bundled ffmpeg: said plainly, without FFmpegKit's list of the phone's properties.
      if (Build.SUPPORTED_64_BIT_ABIS.isEmpty()) {
        "ffmpeg can't run on this phone: its Android is 32-bit (${Build.SUPPORTED_ABIS.joinToString()}), and the app's " +
          "ffmpeg is built for 64-bit phones only. Videos can't be downloaded from YouTube, edited or rendered here"
      } else {
        "ffmpeg couldn't be loaded on this phone (${Build.SUPPORTED_ABIS.joinToString()}): " +
          (error.message ?: error.javaClass.simpleName)
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FfmpegRunner")
    Events("onStatistics")

    AsyncFunction("ffmpegAsync") { runId: String, arguments: List<String>, promise: Promise ->
      val why = unavailable
      if (why != null) {
        promise.reject("E_FFMPEG_UNAVAILABLE", why, null)
      } else {
        val own = bundled
        val run = Run(promise, own != null)
        if (runs.putIfAbsent(runId, run) != null) {
          promise.reject("E_FFMPEG_RUN_ID", "An ffmpeg run with the id $runId is already running.", null)
        } else if (own != null) {
          workers.execute { runProcess(own, runId, run, arguments) }
        } else {
          start(runId, run, arguments)
        }
      }
    }

    Function("cancel") { runId: String ->
      cancelRun(runId)
    }

    AsyncFunction("ffprobeAsync") { arguments: List<String>, promise: Promise ->
      val why = unavailable
      if (why != null) {
        promise.reject("E_FFMPEG_UNAVAILABLE", why, null)
      } else {
        val own = bundled
        if (own != null) workers.execute { probeProcess(own, arguments, promise) } else probe(arguments, promise)
      }
    }

    // Register directories of fonts with fontconfig, which libass and drawtext ask for a family.
    AsyncFunction("setFontDirectoriesAsync") { directories: List<String>, promise: Promise ->
      val why = unavailable
      val context = appContext.reactContext
      if (why != null) {
        promise.reject("E_FFMPEG_UNAVAILABLE", why, null)
      } else if (context == null) {
        promise.reject("E_FFMPEG_CONTEXT", "The Android app context is unavailable.", null)
      } else {
        try {
          val own = bundled
          if (own != null) {
            own.setFontDirectories(directories.map(::stripScheme))
          } else {
            FFmpegKitConfig.setFontDirectoryList(context, directories.map(::stripScheme), null)
          }
          promise.resolve(null)
        } catch (error: Throwable) {
          promise.reject("E_FFMPEG_FONTS", error.localizedMessage ?: error.javaClass.simpleName, error)
        }
      }
    }

    // ffmpeg's version and the ABI it runs as, or why it isn't there.
    AsyncFunction("infoAsync") { promise: Promise ->
      val why = unavailable
      if (why != null) {
        promise.resolve(mapOf("available" to false, "reason" to why, "abis" to Build.SUPPORTED_ABIS.toList()))
      } else if (bundled != null) {
        promise.resolve(
          mapOf(
            "available" to true,
            "ffmpegVersion" to bundledVersion,
            "kitVersion" to "youtubedl-android (subprocess)",
            "buildDate" to "",
            "abi" to (Build.SUPPORTED_ABIS.firstOrNull() ?: ""),
            "abis" to Build.SUPPORTED_ABIS.toList(),
          ),
        )
      } else {
        promise.resolve(
          mapOf(
            "available" to true,
            "ffmpegVersion" to FFmpegKitConfig.getFFmpegVersion(),
            "kitVersion" to FFmpegKitConfig.getVersion(),
            "buildDate" to FFmpegKitConfig.getBuildDate(),
            "abi" to AbiDetect.getAbi(),
            "abis" to Build.SUPPORTED_ABIS.toList(),
          ),
        )
      }
    }

    OnDestroy {
      for (runId in runs.keys.toList()) cancelRun(runId)
      workers.shutdown()
    }
  }

  /** A run of the bundled ffmpeg, from its start to its end, on a thread of `workers`. */
  private fun runProcess(own: BundledFfmpeg, runId: String, run: Run, arguments: List<String>) {
    try {
      if (run.cancelRequested) {
        settle(runId, run, CANCELLED, "Cancelled before it started")
        return
      }
      val process = own.startFfmpeg(arguments)
      run.process = process
      // A cancel that came while the process was being started.
      if (run.cancelRequested) BundledFfmpeg.stop(process)
      var log = ""
      val reader = Thread { log = logTail(process.errorStream) }
      reader.start()
      readProgress(runId, process.inputStream)
      val code = process.waitFor()
      reader.join()
      settle(runId, run, if (run.cancelRequested && code != 0) CANCELLED else code, tail(log))
    } catch (error: Throwable) {
      runs.remove(runId, run)
      if (run.settled.compareAndSet(false, true)) {
        run.promise.reject("E_FFMPEG_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
      }
    }
  }

  /**
   * What `-progress pipe:1` prints, until ffmpeg closes it: blocks of `key=value` lines, each ended
   * by a `progress=` line, sent on as the statistics FFmpegKit gives.
   */
  private fun readProgress(runId: String, stream: InputStream) {
    var seconds = 0.0
    var speed = 0.0
    try {
      stream.bufferedReader().use { reader ->
        while (true) {
          val line = reader.readLine() ?: break
          val at = line.indexOf('=')
          if (at < 0) continue
          val value = line.substring(at + 1).trim()
          when (line.substring(0, at).trim()) {
            "out_time_us" -> value.toDoubleOrNull()?.let { seconds = it / 1_000_000.0 }
            "speed" -> speed = value.removeSuffix("x").trim().toDoubleOrNull() ?: 0.0
            "progress" -> sendEvent("onStatistics", mapOf("runId" to runId, "seconds" to seconds, "speed" to speed))
          }
        }
      }
    } catch (_: Throwable) {
      // The process ended or was killed: its exit code tells.
    }
  }

  /** The end of what a process prints on `stream`, read until it closes it. */
  private fun logTail(stream: InputStream): String {
    val text = StringBuilder()
    try {
      stream.bufferedReader().use { reader ->
        val buffer = CharArray(8192)
        while (true) {
          val count = reader.read(buffer)
          if (count < 0) break
          text.append(buffer, 0, count)
          if (text.length > LOG_TAIL_CHARS * 4) text.delete(0, text.length - LOG_TAIL_CHARS * 2)
        }
      }
    } catch (_: Throwable) {
    }
    return text.toString()
  }

  private fun probeProcess(own: BundledFfmpeg, arguments: List<String>, promise: Promise) {
    try {
      val ended = own.probe(arguments)
      promise.resolve(mapOf("code" to ended.code, "output" to ended.output, "log" to ended.log))
    } catch (error: Throwable) {
      promise.reject("E_FFPROBE_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
    }
  }

  private fun start(runId: String, run: Run, arguments: List<String>) {
    try {
      // The session is made before it is started, so that it is known to `cancel` and to its
      // callbacks before anything of it runs.
      val session = FFmpegSession.create(
        arguments.toTypedArray(),
        FFmpegSessionCompleteCallback { done -> finish(runId, run, done) },
        null,
        StatisticsCallback { statistics -> onStatistics(runId, run, statistics) },
      )
      run.session = session
      if (run.cancelRequested) {
        settle(runId, run, CANCELLED, "Cancelled before it started")
        return
      }
      FFmpegKitConfig.asyncFFmpegExecute(session)
      // A cancel that came while the session was being started.
      if (run.cancelRequested) cancelRun(runId)
    } catch (error: Throwable) {
      runs.remove(runId)
      if (run.settled.compareAndSet(false, true)) {
        run.promise.reject("E_FFMPEG_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
      }
    }
  }

  private fun cancelRun(runId: String) {
    val run = runs[runId] ?: return
    run.cancelRequested = true
    if (run.subprocess) {
      run.process?.let { BundledFfmpeg.stop(it) } // `runProcess` sees the request once it is started
      return
    }
    val session = run.session ?: return // `start` sees the request once the session is made
    // A session still waiting for a thread never runs once its task is cancelled, and never calls
    // back: it is settled here.
    val future = session.future
    if (session.state == SessionState.CREATED && future != null && future.cancel(false)) {
      settle(runId, run, CANCELLED, "Cancelled before it started")
      return
    }
    FFmpegKit.cancel(session.sessionId)
  }

  private fun onStatistics(runId: String, run: Run, statistics: Statistics) {
    // A cancel sent before the native session was set up is lost there: send it again.
    if (run.cancelRequested) {
      FFmpegKit.cancel(statistics.sessionId)
      return
    }
    sendEvent(
      "onStatistics",
      mapOf(
        "runId" to runId,
        // FFmpegKit gives the time written in milliseconds.
        "seconds" to statistics.time / 1000.0,
        "speed" to statistics.speed,
      ),
    )
  }

  private fun finish(runId: String, run: Run, session: FFmpegSession) {
    try {
      val code = session.returnCode?.value
      if (code == null) {
        // The run threw in Java rather than ending: FFmpegKit keeps the stack trace.
        settle(runId, run, -1, tail(logOf(session)) + (session.failStackTrace ?: "ffmpeg failed to run"))
      } else {
        settle(runId, run, code, tail(logOf(session)))
      }
    } catch (error: Throwable) {
      runs.remove(runId)
      if (run.settled.compareAndSet(false, true)) {
        run.promise.reject("E_FFMPEG_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
      }
    }
  }

  private fun settle(runId: String, run: Run, code: Int, log: String) {
    runs.remove(runId, run)
    if (run.settled.compareAndSet(false, true)) {
      run.promise.resolve(mapOf("code" to code, "log" to log))
    }
  }

  /**
   * ffprobe with `arguments`: what it prints (FFmpegKit hands stdout over as log entries of level
   * AV_LOG_STDERR, as it reads them for getMediaInformation) apart from its log.
   */
  private fun probe(arguments: List<String>, promise: Promise) {
    try {
      FFprobeKit.executeWithArgumentsAsync(
        arguments.toTypedArray(),
        FFprobeSessionCompleteCallback { session ->
          try {
            val output = StringBuilder()
            val log = StringBuilder()
            for (entry in session.getAllLogs(LOG_WAIT_MS)) {
              if (entry.level == Level.AV_LOG_STDERR) output.append(entry.message) else log.append(entry.message)
            }
            val code = session.returnCode?.value
            if (code == null) log.append(session.failStackTrace ?: "ffprobe failed to run")
            promise.resolve(mapOf("code" to (code ?: -1), "output" to output.toString(), "log" to log.toString()))
          } catch (error: Throwable) {
            promise.reject("E_FFPROBE_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
          }
        },
      )
    } catch (error: Throwable) {
      promise.reject("E_FFPROBE_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
    }
  }

  private fun logOf(session: Session): String {
    val text = StringBuilder()
    for (entry in session.getAllLogs(LOG_WAIT_MS)) text.append(entry.message)
    return text.toString()
  }

  /** The end of `log`, from the start of a line. */
  private fun tail(log: String): String {
    if (log.length <= LOG_TAIL_CHARS) return log
    val cut = log.substring(log.length - LOG_TAIL_CHARS)
    val line = cut.indexOf('\n')
    return if (line >= 0) cut.substring(line + 1) else cut
  }

  private fun stripScheme(path: String): String =
    if (path.startsWith("file://")) Uri.parse(path).path ?: path.removePrefix("file://") else path
}
