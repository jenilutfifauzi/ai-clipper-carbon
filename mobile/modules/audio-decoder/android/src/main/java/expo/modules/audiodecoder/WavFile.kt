package expo.modules.audiodecoder

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

private const val HEADER_BYTES = 44

/**
 * A mono 16-bit PCM WAV written as it comes: the header's sizes are filled in by [close]. Samples
 * are floats from -1 to 1, clipped.
 */
internal class WavWriter(private val file: File, private val sampleRate: Int) {
  private val output = BufferedOutputStream(FileOutputStream(file), 1 shl 16)
  private val chunk = ByteBuffer.allocate(1 shl 14).order(ByteOrder.LITTLE_ENDIAN)
  var samples = 0L
    private set

  init {
    output.write(ByteArray(HEADER_BYTES))
  }

  fun write(sample: Float) {
    val clipped = if (sample > 1f) 1f else if (sample < -1f) -1f else sample
    chunk.putShort((clipped * 32767f).roundToInt().toShort())
    samples++
    if (!chunk.hasRemaining()) flushChunk()
  }

  /** Raw little-endian 16-bit samples, as read from another such WAV. */
  fun writeRaw(bytes: ByteArray, length: Int) {
    flushChunk()
    output.write(bytes, 0, length)
    samples += length / 2
  }

  private fun flushChunk() {
    if (chunk.position() == 0) return
    output.write(chunk.array(), 0, chunk.position())
    chunk.clear()
  }

  fun close() {
    flushChunk()
    output.close()
    RandomAccessFile(file, "rw").use { raf ->
      raf.seek(0)
      raf.write(header(sampleRate, samples * 2))
    }
  }

  /** Close what is open, keeping nothing (the caller deletes the file). */
  fun abandon() {
    runCatching { output.close() }
  }
}

/** A canonical 44-byte header of a mono 16-bit PCM WAV holding `dataBytes` of samples. */
internal fun header(sampleRate: Int, dataBytes: Long): ByteArray {
  val data = dataBytes.coerceAtMost(0xFFFFFFFFL - 36)
  val buffer = ByteBuffer.allocate(HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
  buffer.put("RIFF".toByteArray(Charsets.US_ASCII))
  buffer.putInt((36 + data).toInt())
  buffer.put("WAVE".toByteArray(Charsets.US_ASCII))
  buffer.put("fmt ".toByteArray(Charsets.US_ASCII))
  buffer.putInt(16)
  buffer.putShort(1) // PCM
  buffer.putShort(1) // mono
  buffer.putInt(sampleRate)
  buffer.putInt(sampleRate * 2) // bytes per second
  buffer.putShort(2) // bytes per frame
  buffer.putShort(16) // bits per sample
  buffer.put("data".toByteArray(Charsets.US_ASCII))
  buffer.putInt(data.toInt())
  return buffer.array()
}

/** Where a mono 16-bit PCM WAV's samples are: the data chunk's offset and size, and its rate. */
internal class WavLayout(val dataOffset: Long, val dataBytes: Long, val sampleRate: Int)

internal fun readLayout(raf: RandomAccessFile): WavLayout {
  val riff = ByteArray(12)
  raf.seek(0)
  raf.readFully(riff)
  if (String(riff, 0, 4, Charsets.US_ASCII) != "RIFF" || String(riff, 8, 4, Charsets.US_ASCII) != "WAVE") {
    throw IOException("Not a WAV file")
  }
  var offset = 12L
  var sampleRate = 0
  var channels = 0
  var bits = 0
  val chunkHeader = ByteArray(8)
  while (offset + 8 <= raf.length()) {
    raf.seek(offset)
    raf.readFully(chunkHeader)
    val id = String(chunkHeader, 0, 4, Charsets.US_ASCII)
    val size = ByteBuffer.wrap(chunkHeader, 4, 4).order(ByteOrder.LITTLE_ENDIAN).int.toLong() and 0xFFFFFFFFL
    val body = offset + 8
    if (id == "fmt ") {
      val fmt = ByteArray(16)
      raf.readFully(fmt)
      val view = ByteBuffer.wrap(fmt).order(ByteOrder.LITTLE_ENDIAN)
      channels = view.getShort(2).toInt()
      sampleRate = view.getInt(4)
      bits = view.getShort(14).toInt()
    } else if (id == "data") {
      if (channels != 1 || bits != 16) throw IOException("Only mono 16-bit WAV files can be sliced")
      return WavLayout(body, minOf(size, raf.length() - body), sampleRate)
    }
    offset = body + size + (size and 1L)
  }
  throw IOException("The WAV file has no samples")
}
