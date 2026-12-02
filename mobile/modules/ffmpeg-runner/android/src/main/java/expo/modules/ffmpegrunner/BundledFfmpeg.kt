package expo.modules.ffmpegrunner

import android.content.Context
import android.os.Build
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import java.io.File
import java.io.InputStream
import java.util.concurrent.TimeUnit

/** How long a stopped ffmpeg is given to end by itself before it is killed. */
private const val STOP_WAIT_MS = 3_000L

/** A program that ended: its exit code, and what it printed on stdout and stderr. */
internal class Ended(val code: Int, val output: String, val log: String)

/**
 * The ffmpeg and ffprobe of a 32-bit phone: youtubedl-android's (Termux's FFmpeg 7.1 with libass,
 * x264, x265, …), which, unlike FFmpegKit, is built for armeabi-v7a. They are executables shipped as
 * native libraries (libffmpeg.so, libffprobe.so), run as subprocesses from the app's
 * nativeLibraryDir, as youtubedl-android runs Python. The shared libraries they link are unpacked on
 * first use from libffmpeg.zip.so, and from Python's libpython.zip.so (libc++_shared.so, libexpat.so,
 * … live there), into noBackupFilesDir.
 *
 * The APK carries these files for armeabi-v7a only (plugins/withFfmpegFor32Bit.js), so `find` gives
 * null on every other phone, which runs FFmpegKit.
 */
internal class BundledFfmpeg private constructor(private val context: Context, binDir: File) {
  private val ffmpeg = File(binDir, FFMPEG).path
  private val ffprobe = File(binDir, FFPROBE).path

  /** fontconfig's configuration naming the app's font directories, once they are set. */
  @Volatile private var fontConfig: File? = null

  /** The directories the programs' shared libraries are in, unpacked if they weren't yet. */
  private val libraries: String by lazy {
    YoutubeDL.getInstance().init(context)
    FFmpeg.getInstance().init(context)
    val packages = File(File(context.noBackupFilesDir, "youtubedl-android"), "packages")
    listOf("ffmpeg", "python").joinToString(":") { File(File(File(packages, it), "usr"), "lib").path }
  }

  /** ffmpeg's version, as its `-version` starts ("7.1.1"). Throws when it can't be started. */
  fun version(): String {
    val ended = run(ffmpeg, listOf("-hide_banner", "-version"))
    val first = ended.output.lineSequence().firstOrNull().orEmpty()
    if (ended.code != 0 || !first.startsWith("ffmpeg version ")) {
      throw IllegalStateException(
        (ended.log.trim().ifEmpty { ended.output.trim() }).ifEmpty { "ffmpeg -version ended with code ${ended.code}" },
      )
    }
    return first.removePrefix("ffmpeg version ").substringBefore(' ')
  }

  /** Start ffmpeg with `arguments`, its progress printed on stdout (`-progress pipe:1`). */
  fun startFfmpeg(arguments: List<String>): Process =
    start(ffmpeg, listOf("-nostdin", "-nostats", "-progress", "pipe:1") + arguments)

  fun probe(arguments: List<String>): Ended = run(ffprobe, arguments)

  /**
   * Have fontconfig, which libass and drawtext ask for a family, read `directories` and the phone's
   * fonts: what FFmpegKitConfig.setFontDirectoryList does for FFmpegKit.
   */
  fun setFontDirectories(directories: List<String>) {
    val home = File(context.cacheDir, "ffmpeg-fontconfig")
    val cache = File(home, "cache")
    cache.mkdirs()
    val dirs = (listOf("/system/fonts") + directories).joinToString("\n") { "  <dir>${escaped(it)}</dir>" }
    val file = File(home, "fonts.conf")
    file.writeText(
      "<?xml version=\"1.0\"?>\n<!DOCTYPE fontconfig SYSTEM \"fonts.dtd\">\n<fontconfig>\n$dirs\n" +
        "  <cachedir>${escaped(cache.path)}</cachedir>\n</fontconfig>\n",
    )
    fontConfig = file
  }

  private fun start(program: String, arguments: List<String>): Process {
    val builder = ProcessBuilder(listOf(program) + arguments)
    builder.directory(context.cacheDir)
    val environment = builder.environment()
    environment["LD_LIBRARY_PATH"] = libraries
    environment["TMPDIR"] = context.cacheDir.path
    environment["HOME"] = context.filesDir.path
    fontConfig?.let { file ->
      environment["FONTCONFIG_FILE"] = file.path
      environment["FONTCONFIG_PATH"] = file.parentFile?.path ?: file.path
    }
    val process = builder.start()
    // Nothing is typed to it.
    try {
      process.outputStream.close()
    } catch (_: Throwable) {
    }
    return process
  }

  private fun run(program: String, arguments: List<String>): Ended {
    val process = start(program, arguments)
    val log = StringBuilder()
    val reader = Thread { log.append(text(process.errorStream)) }
    reader.start()
    val output = text(process.inputStream)
    val code = process.waitFor()
    reader.join()
    return Ended(code, output, log.toString())
  }

  companion object {
    private const val FFMPEG = "libffmpeg.so"
    private const val FFPROBE = "libffprobe.so"

    /** The bundled ffmpeg, when the app runs as a 32-bit process and its files were installed. */
    fun find(context: Context): BundledFfmpeg? {
      if (android.os.Process.is64Bit()) return null
      val dir = File(context.applicationInfo.nativeLibraryDir)
      if (!File(dir, FFMPEG).exists() || !File(dir, FFPROBE).exists()) return null
      return BundledFfmpeg(context.applicationContext, dir)
    }

    /** Stop `process`: asked to end (ffmpeg then closes its output file), and killed if it doesn't. */
    fun stop(process: Process) {
      process.destroy()
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Thread {
          try {
            if (!process.waitFor(STOP_WAIT_MS, TimeUnit.MILLISECONDS)) process.destroyForcibly()
          } catch (_: Throwable) {
          }
        }.start()
      }
    }

    fun text(stream: InputStream): String =
      try {
        stream.bufferedReader().use { it.readText() }
      } catch (_: Throwable) {
        ""
      }

    private fun escaped(text: String): String =
      text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
  }
}
