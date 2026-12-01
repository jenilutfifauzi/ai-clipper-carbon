package expo.modules.vision

import android.content.Context
import com.google.mediapipe.framework.image.ByteBufferImageBuilder
import com.google.mediapipe.framework.image.MPImage
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.facedetector.FaceDetector
import java.math.BigDecimal
import java.math.RoundingMode
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** The model the backend's Face Detector runs (backend/app/config.py's BLAZE_FACE_MODEL), in the assets. */
internal const val FACE_MODEL_ASSET = "blaze_face_full_range.tflite"

/** The model file, read once into a direct buffer as MediaPipe takes it. */
@Volatile private var faceModel: ByteBuffer? = null

private fun faceModel(context: Context): ByteBuffer {
  faceModel?.let { return it }
  val bytes = context.assets.open(FACE_MODEL_ASSET).use { it.readBytes() }
  val buffer = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder())
  buffer.put(bytes)
  buffer.rewind()
  faceModel = buffer
  return buffer
}

/**
 * The time of the `index`-th frame read, as analysis.py's detect_faces gives it: round(index ×
 * step_secs, 3), Python's round (of the exact binary value, ties to even).
 */
internal fun frameAt(index: Int, stepSecs: Double): Double =
  BigDecimal(index.toDouble() * stepSecs).setScale(3, RoundingMode.HALF_EVEN).toDouble()

/**
 * analysis.py's Analyzer.detect_faces, from its frames on: every frame ffmpeg writes into `pipe`
 * (`width`×`height` RGB, 3 bytes a pixel, rows packed) given to MediaPipe's FaceDetector in VIDEO mode
 * on the CPU, timestamped round(at × 1000) ms, faces below `confidence` dropped. Each frame's faces as
 * MediaPipe gives them, on the decoded frame: left, top, width, height (whole pixels) and score, five
 * numbers a face. The boxes are scaled to the Source in JS (src/local/vision/faces.ts).
 */
internal fun detectFaces(
  context: Context,
  run: PipeRun,
  pipe: String,
  width: Int,
  height: Int,
  stepSecs: Double,
  confidence: Float,
  progress: (Int) -> Unit,
  cleanup: MutableList<() -> Unit>,
): List<List<Double>> {
  val reader = PipeReader(run, pipe)
  // Once the result is told (so that JS stops an ffmpeg no longer needed): the rest read and dropped,
  // as an ffmpeg stopped mid-write gets its last frames out to see that it was stopped.
  cleanup.add { reader.use { it.drain() } }
  val options = FaceDetector.FaceDetectorOptions.builder()
    .setBaseOptions(BaseOptions.builder().setModelAssetBuffer(faceModel(context)).setDelegate(Delegate.CPU).build())
    .setRunningMode(RunningMode.VIDEO)
    .setMinDetectionConfidence(confidence)
    .build()
  return FaceDetector.createFromOptions(context, options).use { detector ->
    val row = width * 3
    // MediaPipe's RGB rows start on 4-byte boundaries (PacketCreator.createImage).
    val stride = (row + 3) / 4 * 4
    val frame = ByteArray(row * height)
    val image = ByteBuffer.allocateDirect(stride * height)
    val frames = ArrayList<List<Double>>()
    while (reader.readFully(frame)) {
      image.clear()
      if (stride == row) {
        image.put(frame)
      } else {
        for (y in 0 until height) {
          image.position(y * stride)
          image.put(frame, y * row, row)
        }
      }
      image.rewind()
      val at = frameAt(frames.size, stepSecs)
      val picture = ByteBufferImageBuilder(image, width, height, MPImage.IMAGE_FORMAT_RGB).build()
      val result = detector.detectForVideo(picture, Math.rint(at * 1000).toLong())
      val faces = ArrayList<Double>()
      for (detection in result.detections()) {
        val box = detection.boundingBox()
        val categories = detection.categories()
        faces.add(box.left.toDouble())
        faces.add(box.top.toDouble())
        faces.add(box.width().toDouble())
        faces.add(box.height().toDouble())
        faces.add(if (categories.isEmpty()) 0.0 else categories[0].score().toDouble())
      }
      frames.add(faces)
      progress(frames.size)
    }
    frames
  }
}
