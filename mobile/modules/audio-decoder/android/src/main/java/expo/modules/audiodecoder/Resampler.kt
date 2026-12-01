package expo.modules.audiodecoder

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.sin

/**
 * A streaming band-limited resampler for mono float audio: each output sample is the input
 * convolved with a Blackman-windowed sinc low-pass centred on the output sample's position, so that
 * what is above the output's Nyquist frequency is filtered out before it could fold back (aliasing),
 * as ffmpeg's `-ar` does. The kernel is tabulated at PHASES fractional positions (polyphase), each
 * row normalised to a gain of 1.
 *
 * Feed it with [push], then [finish] once; it hands each output sample to [sink].
 */
internal class Resampler(inRate: Int, outRate: Int, private val sink: (Float) -> Unit) {
  // Input samples per output sample.
  private val step = inRate.toDouble() / outRate
  // The low-pass's cutoff, in cycles per input sample: 90% of the lower of the two Nyquist frequencies.
  private val cutoff = 0.5 * min(1.0, outRate.toDouble() / inRate) * 0.9
  // Taps either side of the output position: ZERO_CROSSINGS zero crossings of the sinc.
  private val half = ceil(ZERO_CROSSINGS / (2 * cutoff)).toInt()
  private val taps = 2 * half
  private val table: Array<FloatArray> = Array(PHASES + 1) { phase -> row(phase.toDouble() / PHASES) }

  // Input samples from absolute index `start` on; `count` of them are held. Index -half.. -1 are the
  // silence before the first sample, so the first outputs have a whole window.
  private var buffer = FloatArray(1 shl 16)
  private var start = -half.toLong()
  private var count = half
  // Input samples pushed so far, and output samples made.
  private var pushed = 0L
  private var made = 0L

  private fun row(frac: Double): FloatArray {
    val values = DoubleArray(taps) { k ->
      val distance = (k - half + 1) - frac
      kernel(distance)
    }
    val sum = values.sum()
    return FloatArray(taps) { k -> (values[k] / sum).toFloat() }
  }

  private fun kernel(distance: Double): Double {
    if (distance <= -half || distance >= half) return 0.0
    val x = 2 * cutoff * distance
    val sinc = if (x == 0.0) 1.0 else sin(PI * x) / (PI * x)
    val window = 0.42 + 0.5 * cos(PI * distance / half) + 0.08 * cos(2 * PI * distance / half)
    return 2 * cutoff * sinc * window
  }

  fun push(samples: FloatArray, length: Int) {
    ensureRoom(length)
    System.arraycopy(samples, 0, buffer, count, length)
    count += length
    pushed += length
    drain(pushed)
  }

  /** Make the last outputs, with silence after the last input sample. */
  fun finish() {
    val silence = FloatArray(half + 1)
    ensureRoom(silence.size)
    System.arraycopy(silence, 0, buffer, count, silence.size)
    count += silence.size
    drain(pushed)
  }

  // Make every output whose window is held, and whose position is before input sample `limit`.
  private fun drain(limit: Long) {
    val held = start + count
    while (true) {
      val position = made * step
      if (position >= limit) break
      val base = floor(position).toLong()
      if (base + half >= held) break
      // The row for the fraction nearest the position's (row PHASES is a fraction of 1, still from `base`).
      val phase = ((position - base) * PHASES + 0.5).toInt().coerceIn(0, PHASES)
      val kernel = table[phase]
      val first = (base - half + 1 - start).toInt()
      var acc = 0f
      for (k in 0 until taps) acc += buffer[first + k] * kernel[k]
      sink(acc)
      made++
    }
    // Drop what no later output needs.
    val needed = floor(made * step).toLong() - half + 1
    val drop = (needed - start).toInt()
    if (drop > buffer.size / 2) {
      System.arraycopy(buffer, drop, buffer, 0, count - drop)
      count -= drop
      start += drop
    }
  }

  private fun ensureRoom(extra: Int) {
    if (count + extra <= buffer.size) return
    var size = buffer.size
    while (count + extra > size) size *= 2
    buffer = buffer.copyOf(size)
  }

  private companion object {
    const val ZERO_CROSSINGS = 24
    const val PHASES = 512
  }
}
