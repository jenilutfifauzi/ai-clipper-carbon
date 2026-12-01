package expo.modules.audiodecoder

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteOrder
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** Speech's sample rate: what Whisper hears. */
private const val TARGET_RATE = 16_000
private const val TIMEOUT_US = 10_000L

private class Failure(val code: String, message: String) : Exception(message)

private class Cancelled : Exception("Cancelled")

/**
 * Audio for transcription (backend/app/audio.py's `decode`, without ffmpeg): a file's first audio
 * track decoded with MediaExtractor and MediaCodec, mixed down to mono, resampled to 16 kHz through a
 * windowed-sinc low-pass, and written as a 16-bit PCM WAV, which whisper.rn reads. And slices of such
 * a WAV joined into another, for the chunks and the speech Whisper is given.
 *
 * The work runs on a thread of its own, one task at a time, never on the modules' queue, so that
 * `cancel` is heard while it runs; `cancel` stops every task asked for before it.
 */
class AudioDecoderModule : Module() {
  private val worker: ExecutorService = Executors.newSingleThreadExecutor()
  // Raised by each cancel: a task started under an earlier one stops at its next buffer.
  private val generation = AtomicInteger(0)

  override fun definition() = ModuleDefinition {
    Name("AudioDecoder")
    Events("onDecodeProgress")

    AsyncFunction("decodeToWavAsync") { sourceUri: String, destPath: String, startSec: Double, endSec: Double, promise: Promise ->
      val context = appContext.reactContext
      val asked = generation.get()
      if (context == null) {
        promise.reject("E_DECODE_CONTEXT", "The Android app context is unavailable.", null)
      } else {
        runTask(promise) {
          decode(context, sourceUri, File(stripScheme(destPath)), startSec, endSec) { generation.get() != asked }
        }
      }
    }

    AsyncFunction("sliceWavAsync") { sourcePath: String, destPath: String, ranges: List<Double>, promise: Promise ->
      val asked = generation.get()
      runTask(promise) {
        slice(File(stripScheme(sourcePath)), File(stripScheme(destPath)), ranges) { generation.get() != asked }
      }
    }

    Function("cancel") {
      generation.incrementAndGet()
    }

    OnDestroy {
      generation.incrementAndGet()
      worker.shutdown()
    }
  }

  private fun runTask(promise: Promise, task: () -> Map<String, Any?>) {
    worker.execute {
      try {
        promise.resolve(task())
      } catch (error: Cancelled) {
        promise.reject("E_CANCELLED", "Cancelled", null)
      } catch (error: Failure) {
        promise.reject(error.code, error.message, null)
      } catch (error: Throwable) {
        promise.reject("E_DECODE_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
      }
    }
  }

  private fun stripScheme(path: String): String =
    if (path.startsWith("file://")) Uri.parse(path).path ?: path.removePrefix("file://") else path

  /**
   * The first audio track of `sourceUri` from `startSec` to `endSec` (to its end when `endSec` isn't
   * after `startSec`), as a 16 kHz mono 16-bit WAV at `dest`, written whole or not at all.
   */
  private fun decode(
    context: Context,
    sourceUri: String,
    dest: File,
    startSec: Double,
    endSec: Double,
    cancelled: () -> Boolean,
  ): Map<String, Any?> {
    val extractor = MediaExtractor()
    var codec: MediaCodec? = null
    var writer: WavWriter? = null
    val partial = File(dest.parentFile, "${dest.name}.part")
    try {
      val uri = Uri.parse(sourceUri)
      if (uri.scheme == null || uri.scheme == "file") {
        extractor.setDataSource(uri.path ?: sourceUri)
      } else {
        extractor.setDataSource(context, uri, null)
      }
      val track = (0 until extractor.trackCount).firstOrNull { index ->
        extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw Failure("E_NO_AUDIO", "This file has no sound.")
      extractor.selectTrack(track)
      val format = extractor.getTrackFormat(track)
      val mime = format.getString(MediaFormat.KEY_MIME)!!

      val startUs = (maxOf(startSec, 0.0) * 1_000_000).toLong()
      val endUs = if (endSec > startSec) (endSec * 1_000_000).toLong() else Long.MAX_VALUE
      val durationUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else -1L
      val spanUs = (if (endUs != Long.MAX_VALUE) endUs else durationUs) - startUs
      if (startUs > 0) extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

      dest.parentFile?.mkdirs()
      partial.delete()
      val wav = WavWriter(partial, TARGET_RATE)
      writer = wav

      val decoder = MediaCodec.createDecoderByType(mime)
      codec = decoder
      decoder.configure(format, null, null, 0)
      decoder.start()

      var channels = if (format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 1
      var rate = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) format.getInteger(MediaFormat.KEY_SAMPLE_RATE) else TARGET_RATE
      var floatPcm = false
      var resampler: Resampler? = null
      var mono = FloatArray(4096)
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var reported = -1
      var reportedAt = 0L

      while (!outputDone) {
        if (cancelled()) throw Cancelled()
        if (!inputDone) {
          val inIndex = decoder.dequeueInputBuffer(TIMEOUT_US)
          if (inIndex >= 0) {
            val input = decoder.getInputBuffer(inIndex)!!
            val size = extractor.readSampleData(input, 0)
            val time = extractor.sampleTime
            if (size < 0 || time > endUs) {
              decoder.queueInputBuffer(inIndex, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              decoder.queueInputBuffer(inIndex, 0, size, time, 0)
              extractor.advance()
            }
          }
        }
        val outIndex = decoder.dequeueOutputBuffer(info, TIMEOUT_US)
        if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          val output = decoder.outputFormat
          if (output.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = output.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
          if (output.containsKey(MediaFormat.KEY_SAMPLE_RATE)) rate = output.getInteger(MediaFormat.KEY_SAMPLE_RATE)
          floatPcm = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N &&
            output.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
            output.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
        } else if (outIndex >= 0) {
          val output = decoder.getOutputBuffer(outIndex)
          if (output != null && info.size > 0) {
            output.position(info.offset)
            output.limit(info.offset + info.size)
            val ordered = output.slice().order(ByteOrder.LITTLE_ENDIAN)
            val frames = info.size / ((if (floatPcm) 4 else 2) * maxOf(channels, 1))
            if (mono.size < frames) mono = FloatArray(frames)
            // The frames of this buffer within the range, by their times.
            var first = 0
            var last = frames
            val frameUs = 1_000_000.0 / rate
            if (info.presentationTimeUs < startUs) {
              first = minOf(frames, Math.ceil((startUs - info.presentationTimeUs) / frameUs).toInt())
            }
            if (endUs != Long.MAX_VALUE) {
              val untilEnd = Math.ceil((endUs - info.presentationTimeUs) / frameUs).toLong()
              if (untilEnd < frames) {
                last = maxOf(first, untilEnd.toInt())
                outputDone = true
              }
            }
            val count = last - first
            if (count > 0) {
              mixDown(ordered, floatPcm, maxOf(channels, 1), first, count, mono)
              if (rate == TARGET_RATE) {
                for (i in 0 until count) wav.write(mono[i])
              } else {
                val active = resampler ?: Resampler(rate, TARGET_RATE) { sample -> wav.write(sample) }.also { resampler = it }
                active.push(mono, count)
              }
            }
            if (spanUs > 0) {
              val percent = (100.0 * (info.presentationTimeUs - startUs) / spanUs).toInt().coerceIn(0, 100)
              val now = SystemClock.elapsedRealtime()
              if (percent != reported && now - reportedAt >= 250) {
                reported = percent
                reportedAt = now
                sendEvent("onDecodeProgress", mapOf("progress" to percent / 100.0))
              }
            }
          }
          decoder.releaseOutputBuffer(outIndex, false)
          if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outputDone = true
        }
      }
      resampler?.finish()
      wav.close()
      writer = null
      if (wav.samples == 0L) throw Failure("E_NO_AUDIO", "This file's sound is empty.")
      dest.delete()
      if (!partial.renameTo(dest)) throw Failure("E_DECODE_STORAGE", "Could not save the decoded sound.")
      sendEvent("onDecodeProgress", mapOf("progress" to 1.0))
      return mapOf(
        "samples" to wav.samples.toDouble(),
        "sampleRate" to TARGET_RATE,
        "duration" to wav.samples.toDouble() / TARGET_RATE,
      )
    } finally {
      writer?.abandon()
      codec?.let { runCatching { it.stop() }; runCatching { it.release() } }
      extractor.release()
      if (partial.exists()) partial.delete()
    }
  }

  /** `count` frames from frame `first` of a PCM buffer, each the average of its channels. */
  private fun mixDown(buffer: java.nio.ByteBuffer, floatPcm: Boolean, channels: Int, first: Int, count: Int, out: FloatArray) {
    if (floatPcm) {
      val samples = buffer.asFloatBuffer()
      for (i in 0 until count) {
        val frame = (first + i) * channels
        var sum = 0f
        for (c in 0 until channels) sum += samples.get(frame + c)
        out[i] = sum / channels
      }
    } else {
      val samples = buffer.asShortBuffer()
      for (i in 0 until count) {
        val frame = (first + i) * channels
        var sum = 0f
        for (c in 0 until channels) sum += samples.get(frame + c) / 32768f
        out[i] = sum / channels
      }
    }
  }

  /**
   * The samples of the mono 16-bit WAV `source` in `ranges` (pairs of sample indices, start
   * inclusive and end exclusive, in order), joined into a WAV at `dest`.
   */
  private fun slice(source: File, dest: File, ranges: List<Double>, cancelled: () -> Boolean): Map<String, Any?> {
    if (ranges.size % 2 != 0) throw Failure("E_SLICE_RANGES", "The ranges must come in pairs.")
    val partial = File(dest.parentFile, "${dest.name}.part")
    dest.parentFile?.mkdirs()
    RandomAccessFile(source, "r").use { raf ->
      val layout = readLayout(raf)
      val total = layout.dataBytes / 2
      val writer = WavWriter(partial, layout.sampleRate)
      try {
        val bytes = ByteArray(1 shl 16)
        for (pair in ranges.indices step 2) {
          if (cancelled()) throw Cancelled()
          val from = ranges[pair].toLong().coerceIn(0L, total)
          val to = ranges[pair + 1].toLong().coerceIn(from, total)
          var left = (to - from) * 2
          raf.seek(layout.dataOffset + from * 2)
          while (left > 0) {
            val length = minOf(left, bytes.size.toLong()).toInt()
            raf.readFully(bytes, 0, length)
            writer.writeRaw(bytes, length)
            left -= length
          }
        }
        writer.close()
      } catch (error: Throwable) {
        writer.abandon()
        partial.delete()
        throw error
      }
      dest.delete()
      if (!partial.renameTo(dest)) throw Failure("E_DECODE_STORAGE", "Could not save the sliced sound.")
      return mapOf(
        "samples" to writer.samples.toDouble(),
        "sampleRate" to layout.sampleRate,
        "duration" to writer.samples.toDouble() / layout.sampleRate,
      )
    }
  }
}
