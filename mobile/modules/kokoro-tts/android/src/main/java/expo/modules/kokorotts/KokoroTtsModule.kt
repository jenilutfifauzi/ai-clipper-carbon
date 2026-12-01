package expo.modules.kokorotts

import android.net.Uri
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

// The lexicon sherpa-onnx's own Kokoro invocation reads English with (backend/app/kokoro.py's _LEXICON).
private const val LEXICON = "lexicon-us-en.txt"

private class Failure(val code: String, message: String) : Exception(message)

internal class Cancelled : Exception("Cancelled")

/**
 * Kokoro on the phone (backend/app/kokoro.py): its model's archive checked and unpacked, and sherpa-onnx's
 * OfflineTts reading one sentence at a time into a WAV.
 *
 * The engine is loaded from the model's folder as the server's `_sherpa_tts` loads it: the folder's
 * .onnx network, voices.bin, tokens.txt, espeak-ng-data and the American English lexicon, with half
 * the phone's cores (at most 4). It is kept until `unloadAsync`. A read's float samples are clipped to
 * -1…1, scaled by 32767 and rounded half to even (numpy's `round`), as KokoroSpeech.read does, and
 * written as a mono 16-bit WAV (narration.py's `_write_wav`).
 *
 * Reads run on a thread of their own, one at a time, and so do the checksum and the unpack, on
 * another, so that installing the model never waits for a read.
 */
class KokoroTtsModule : Module() {
  private val speech: ExecutorService = Executors.newSingleThreadExecutor()
  private val files: ExecutorService = Executors.newSingleThreadExecutor()
  // The loaded engine and the folder it was loaded from; touched on `speech` only.
  private var tts: OfflineTts? = null
  private var loadedFrom: String? = null

  override fun definition() = ModuleDefinition {
    Name("KokoroTts")

    AsyncFunction("sha256Async") { path: String, promise: Promise ->
      run(files, promise) { sha256(File(stripScheme(path))) }
    }

    AsyncFunction("unpackAsync") { archivePath: String, folderPath: String, promise: Promise ->
      run(files, promise) {
        try {
          TarUnpacker(File(stripScheme(archivePath)), File(stripScheme(folderPath))) { false }.unpack()
        } catch (error: OutsideMember) {
          throw Failure("E_OUTSIDE", error.member)
        } catch (error: Cancelled) {
          throw error
        } catch (error: Failure) {
          throw error
        } catch (error: Throwable) {
          throw Failure("E_UNPACK", error.localizedMessage ?: error.javaClass.simpleName)
        }
        null
      }
    }

    AsyncFunction("loadAsync") { folderPath: String, promise: Promise ->
      run(speech, promise) {
        val engine = engine(stripScheme(folderPath))
        mapOf("sampleRate" to engine.sampleRate(), "speakers" to engine.numSpeakers())
      }
    }

    AsyncFunction("generateAsync") { folderPath: String, text: String, sid: Int, speed: Double, wavPath: String, promise: Promise ->
      run(speech, promise) {
        val audio = engine(stripScheme(folderPath)).generate(text, sid, speed.toFloat())
        if (audio.samples.isEmpty()) throw Failure("E_NO_AUDIO", "Kokoro gave no audio for a sentence")
        writeWav(File(stripScheme(wavPath)), audio.samples, audio.sampleRate)
        mapOf("samples" to audio.samples.size, "sampleRate" to audio.sampleRate)
      }
    }

    AsyncFunction("unloadAsync") { promise: Promise ->
      run(speech, promise) {
        unload()
        null
      }
    }

    OnDestroy {
      speech.execute { unload() }
      speech.shutdown()
      files.shutdown()
    }
  }

  private fun run(executor: ExecutorService, promise: Promise, task: () -> Any?) {
    executor.execute {
      try {
        promise.resolve(task())
      } catch (error: Cancelled) {
        promise.reject("E_CANCELLED", "Cancelled", null)
      } catch (error: Failure) {
        promise.reject(error.code, error.message, null)
      } catch (error: Throwable) {
        promise.reject("E_KOKORO", error.localizedMessage ?: error.javaClass.simpleName, error)
      }
    }
  }

  private fun stripScheme(path: String): String =
    if (path.startsWith("file://")) Uri.parse(path).path ?: path.removePrefix("file://") else path

  private fun unload() {
    tts?.release()
    tts = null
    loadedFrom = null
  }

  /** The engine loaded from `folder`, loaded now if it isn't (or was loaded from another). */
  private fun engine(folder: String): OfflineTts {
    val loaded = tts
    if (loaded != null && loadedFrom == folder) return loaded
    unload()
    val made = load(File(folder))
    tts = made
    loadedFrom = folder
    return made
  }

  private fun load(folder: File): OfflineTts {
    val model = folder.listFiles()?.filter { it.isFile && it.name.endsWith(".onnx") }?.minByOrNull { it.name }
    val needed = listOf(File(folder, "voices.bin"), File(folder, "tokens.txt"), File(folder, LEXICON))
    if (model == null || needed.any { !it.isFile } || !File(folder, "espeak-ng-data").isDirectory) {
      throw Failure("E_MISSING", "Kokoro's model folder is missing files: remove Kokoro and download it again")
    }
    val kokoro = OfflineTtsKokoroModelConfig(
      model = model.path,
      voices = File(folder, "voices.bin").path,
      tokens = File(folder, "tokens.txt").path,
      dataDir = File(folder, "espeak-ng-data").path,
      lexicon = File(folder, LEXICON).path,
    )
    val config = OfflineTtsConfig(model = OfflineTtsModelConfig(kokoro = kokoro, numThreads = threads()))
    try {
      return OfflineTts(assetManager = null, config = config)
    } catch (error: IllegalArgumentException) {
      // sherpa-onnx refused the config (its Validate()): a file it needs is missing or unreadable.
      throw Failure("E_MISSING", "Kokoro's model folder is missing files: remove Kokoro and download it again")
    } catch (error: Throwable) {
      val reason = error.localizedMessage ?: error.javaClass.simpleName
      throw Failure("E_LOAD", "Kokoro's model couldn't be loaded ($reason): remove Kokoro and download it again")
    }
  }

  /** Threads for a read: half the phone's cores, at most 4 (kokoro.py's `_threads`). */
  private fun threads(): Int = maxOf(1, minOf(4, Runtime.getRuntime().availableProcessors() / 2))

  private fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    FileInputStream(file).use { input ->
      val buffer = ByteArray(1 shl 20)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
  }

  /** `samples` as a mono 16-bit PCM WAV at `rate`, as Python's wave module writes one. */
  private fun writeWav(file: File, samples: FloatArray, rate: Int) {
    file.parentFile?.mkdirs()
    val data = ByteBuffer.allocate(samples.size * 2).order(ByteOrder.LITTLE_ENDIAN)
    for (sample in samples) {
      val clipped = if (sample > 1f) 1f else if (sample < -1f) -1f else sample
      data.putShort(Math.rint((clipped * 32767f).toDouble()).toInt().toShort())
    }
    val bytes = data.array()
    val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    header.put("RIFF".toByteArray(Charsets.US_ASCII))
    header.putInt(36 + bytes.size)
    header.put("WAVE".toByteArray(Charsets.US_ASCII))
    header.put("fmt ".toByteArray(Charsets.US_ASCII))
    header.putInt(16)
    header.putShort(1)
    header.putShort(1)
    header.putInt(rate)
    header.putInt(rate * 2)
    header.putShort(2)
    header.putShort(16)
    header.put("data".toByteArray(Charsets.US_ASCII))
    header.putInt(bytes.size)
    BufferedOutputStream(FileOutputStream(file)).use { output ->
      output.write(header.array())
      output.write(bytes)
    }
  }
}
