package expo.modules.vision

import android.os.SystemClock
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** Progress is sent at most this often (the result counts the frames in the end). */
private const val PROGRESS_MS = 200L

class FaceRunOptions : Record {
  @Field val width: Int = 0
  @Field val height: Int = 0
  @Field val stepSecs: Double = 0.0
  @Field val confidence: Double = 0.5
}

class MatteRunOptions : Record {
  @Field val width: Int = 0
  @Field val height: Int = 0
  @Field val count: Int = 0
  @Field val warm: Int = 0
}

/**
 * The phone's Face Detector and person model (src/local/native/faces.ts, matter.ts): MediaPipe's
 * BlazeFace and Robust Video Matting on frames an ffmpeg (FFmpegKit, modules/ffmpeg-runner) decodes
 * into a named pipe, as the backend's ffmpeg writes them to its stdout; a Matte's alphas written into
 * another pipe an ffmpeg encodes.
 *
 * A run is made (`makeRun`, its pipes made) before its ffmpegs start; JS says when an ffmpeg on one of
 * its pipes has ended (`ended`), so that a pipe whose ffmpeg failed before opening it ends too, and
 * releases it once done. The work runs on threads of its own, never on the modules' queue; `cancel`
 * stops a run at its next frame.
 */
class VisionModule : Module() {
  private val workers: ExecutorService = Executors.newCachedThreadPool()

  override fun definition() = ModuleDefinition {
    Name("Vision")
    Events("onProgress")

    Function("makeRun") { runId: String, pipes: List<String> ->
      PipeRuns.make(runId, pipes)
    }

    Function("ended") { runId: String, pipe: String ->
      PipeRuns.end(runId, pipe)
    }

    Function("cancel") { runId: String ->
      PipeRuns.cancel(runId)
    }

    Function("releaseRun") { runId: String ->
      PipeRuns.release(runId)
    }

    AsyncFunction("detectFacesAsync") { runId: String, pipe: String, options: FaceRunOptions, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("E_VISION_CONTEXT", "The Android app context is unavailable.", null)
      } else {
        work(promise) { cleanup ->
          val run = PipeRuns.get(runId)
          val report = progress(runId)
          detectFaces(context, run, pipe, options.width, options.height, options.stepSecs, options.confidence.toFloat(), report, cleanup)
        }
      }
    }

    AsyncFunction("matteAsync") { runId: String, model: String, input: String, output: String, options: MatteRunOptions, promise: Promise ->
      work(promise) { cleanup ->
        val run = PipeRuns.get(runId)
        matteFrames(run, model, input, output, options.width, options.height, options.count, options.warm, progress(runId), cleanup)
      }
    }

    AsyncFunction("matteStillAsync") { model: String, input: String, output: String, width: Int, height: Int, promise: Promise ->
      work(promise) { _ ->
        matteStill(model, input, output, width, height)
        null
      }
    }

    // Forget the loaded person model: its file is being removed.
    Function("releaseModel") {
      Rvm.release()
    }

    OnDestroy {
      PipeRuns.cancelAll()
      workers.shutdown()
    }
  }

  /** Each frame's count, sent as onProgress with the run's id, at most every PROGRESS_MS. */
  private fun progress(runId: String): (Int) -> Unit {
    var sent = 0L
    return { done ->
      val now = SystemClock.elapsedRealtime()
      if (now - sent >= PROGRESS_MS) {
        sent = now
        sendEvent("onProgress", mapOf("runId" to runId, "done" to done))
      }
    }
  }

  /**
   * Run `task` on a worker, its value or failure told to `promise`; then what it left to `cleanup`
   * (its pipes drained), once JS has heard and can stop the ffmpegs.
   */
  private fun work(promise: Promise, task: (MutableList<() -> Unit>) -> Any?) {
    workers.execute {
      val cleanup = ArrayList<() -> Unit>()
      try {
        promise.resolve(task(cleanup))
      } catch (error: Cancelled) {
        promise.reject("E_CANCELLED", "Cancelled", null)
      } catch (error: PipeClosed) {
        promise.reject("E_PIPE_CLOSED", error.message, null)
      } catch (error: Throwable) {
        promise.reject("E_VISION_FAILED", error.localizedMessage ?: error.javaClass.simpleName, error)
      } finally {
        for (step in cleanup) {
          try {
            step()
          } catch (_: Throwable) {
          }
        }
      }
    }
  }
}
