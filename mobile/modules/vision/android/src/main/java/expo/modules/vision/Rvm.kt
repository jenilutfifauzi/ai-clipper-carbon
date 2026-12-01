package expo.modules.vision

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.max
import kotlin.math.min

/** The longest side RVM works on inside (matte.py's RVM_INNER_SIDE): its README's choice for HD video. */
private const val RVM_INNER_SIDE = 480.0

/**
 * Robust Video Matting's MobileNetV3 (backend/app/person_model.py's file) through onnxruntime on the
 * CPU, as backend/app/matte.py's RvmMatter runs it where CoreML can't be had: the model itself, its
 * recurrent states starting as 1×1×1×1 zeros and its downsample_ratio min(1, 480 / the frame's long
 * side). Loaded once per model file.
 */
internal class Rvm private constructor(val path: String, private val options: OrtSession.SessionOptions, private val session: OrtSession) {
  companion object {
    @Volatile private var loaded: Rvm? = null

    @Synchronized fun of(path: String): Rvm {
      loaded?.let { if (it.path == path && File(path).isFile) return it }
      loaded?.close()
      loaded = null
      val environment = OrtEnvironment.getEnvironment()
      // onnxruntime's defaults, as the backend's InferenceSession has them.
      val options = OrtSession.SessionOptions()
      val session = try {
        environment.createSession(path, options)
      } catch (error: Throwable) {
        options.close()
        throw error
      }
      return Rvm(path, options, session).also { loaded = it }
    }

    /** Forget the loaded model (its file was removed). */
    @Synchronized fun release() {
      loaded?.close()
      loaded = null
    }
  }

  private fun close() {
    session.close()
    options.close()
  }

  /**
   * A run with fresh recurrent state (RvmMatter.run): called with each frame in turn (`width`×`height`
   * RGB, 3 bytes a pixel), it gives the frame's alpha (one byte a pixel: 255 keeps, 0 takes away).
   */
  fun run(width: Int, height: Int): Matting = Matting(width, height)

  inner class Matting(private val width: Int, private val height: Int) : AutoCloseable {
    private val environment = OrtEnvironment.getEnvironment()
    private val pixels = width * height
    private val source: FloatBuffer =
      ByteBuffer.allocateDirect(pixels * 3 * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
    private val ratio: OnnxTensor = OnnxTensor.createTensor(
      environment,
      FloatBuffer.wrap(floatArrayOf(min(1.0, RVM_INNER_SIDE / max(width, height)).toFloat())),
      longArrayOf(1),
    )
    private val zeros: List<OnnxTensor> = (1..4).map {
      OnnxTensor.createTensor(environment, FloatBuffer.wrap(floatArrayOf(0f)), longArrayOf(1, 1, 1, 1))
    }
    // The last run's results, whose recurrent states (r1o..r4o) the next run is given.
    private var previous: OrtSession.Result? = null

    /** The alpha of `frame` (`width`×`height`×3 bytes) into `alpha` (`width`×`height` bytes). */
    fun alpha(frame: ByteArray, alpha: ByteArray) {
      // (frame / 255) as float32, channels first: matte.py's `(frame.astype(np.float32) / 255).transpose(2, 0, 1)[None]`.
      source.clear()
      for (channel in 0 until 3) {
        var at = channel
        for (i in 0 until pixels) {
          source.put((frame[at].toInt() and 0xFF).toFloat() / 255f)
          at += 3
        }
      }
      source.rewind()
      OnnxTensor.createTensor(environment, source, longArrayOf(1, 3, height.toLong(), width.toLong())).use { src ->
        val inputs = HashMap<String, OnnxTensor>()
        inputs["src"] = src
        inputs["downsample_ratio"] = ratio
        val last = previous
        for (i in 1..4) {
          inputs["r${i}i"] = if (last == null) zeros[i - 1] else last.get("r${i}o").get() as OnnxTensor
        }
        val result = session.run(inputs)
        previous = result
        last?.close()
        val pha = (result.get("pha").get() as OnnxTensor).floatBuffer
        // np.clip(np.rint(pha * 255), 0, 255): float32 product, rounded half to even.
        for (i in 0 until pixels) {
          val value = Math.rint((pha.get(i) * 255f).toDouble())
          alpha[i] = (if (value < 0.0) 0.0 else if (value > 255.0) 255.0 else value).toInt().toByte()
        }
      }
    }

    override fun close() {
      previous?.close()
      previous = null
      ratio.close()
      for (zero in zeros) zero.close()
    }
  }
}

/**
 * matte.py's Mattes._made, from its frames on: the frames an ffmpeg decodes into `input` (the run's
 * from its warm-up, `width`×`height` RGB) given in turn to one run of the model; the alphas after the
 * first `warm` written to `output` (gray, one byte a pixel), which another ffmpeg encodes, until
 * `count` are; then, when the frames ran out first, the last alpha (black when there was none) held
 * until there are `count`. How many frames were read, and how many alphas written (before holding).
 */
internal fun matteFrames(
  run: PipeRun,
  model: String,
  input: String,
  output: String,
  width: Int,
  height: Int,
  count: Int,
  warm: Int,
  progress: (Int) -> Unit,
  cleanup: MutableList<() -> Unit>,
): Map<String, Int> {
  val reader = PipeReader(run, input)
  // Once the result is told (so that JS stops the decoder, as matte.py kills it once the piece has its
  // frames): the rest read and dropped, as a stopped ffmpeg gets its last writes out to see it.
  cleanup.add { reader.use { it.drain() } }
  return PipeWriter(run, output).use { writer ->
    val frame = ByteArray(width * height * 3)
    var last = ByteArray(width * height)
    var read = 0
    var written = 0
    Rvm.of(model).run(width, height).use { matting ->
      while (written < count && reader.readFully(frame)) {
        val alpha = ByteArray(width * height)
        matting.alpha(frame, alpha)
        last = alpha
        read += 1
        if (read > warm) {
          writer.write(alpha)
          written += 1
          progress(written)
        }
      }
    }
    // A piece holds one frame per frame of its item: one cut short at the item's end has its
    // last Matte frame held.
    repeat(count - written) { writer.write(last) }
    mapOf("read" to read, "written" to written)
  }
}

/**
 * matte.py's Mattes._still, from its picture on: the one frame in the file `input` (`width`×`height`
 * RGB) given to one run of the model, its alpha written to the file `output` (gray).
 */
internal fun matteStill(model: String, input: String, output: String, width: Int, height: Int) {
  val frame = File(input).readBytes()
  if (frame.size != width * height * 3) throw IllegalArgumentException("The picture has ${frame.size} bytes, not ${width * height * 3}")
  val alpha = ByteArray(width * height)
  Rvm.of(model).run(width, height).use { matting -> matting.alpha(frame, alpha) }
  File(output).writeBytes(alpha)
}
