package expo.modules.vision

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import java.io.File
import java.io.FileDescriptor
import java.util.concurrent.ConcurrentHashMap

/** How long a wait on a pipe lasts before the run's flags are looked at again. */
private const val WAIT_MS = 100
/** How long to wait, between tries, for the other end of a pipe to be opened. */
private const val OPEN_RETRY_MS = 20L

internal class Cancelled : Exception("Cancelled")

/** The ffmpeg at the other end of a pipe ended before the run had all it needed of it. */
internal class PipeClosed(message: String) : Exception(message)

/**
 * One run of the module: the named pipes (FIFOs) its ffmpegs write frames into and read frames from,
 * as the backend's subprocess pipes (stdout, stdin) are, and what JS has told of them: that the
 * ffmpeg on a pipe has ended (`ended`), or that the run is cancelled.
 *
 * FFmpegKit runs ffmpeg in this process and has no stdout to give: ffmpeg is handed a pipe's path as
 * its output (or input) file instead, and this module reads (or writes) the other end.
 */
internal class PipeRun(val pipes: List<String>) {
  @Volatile var cancelled = false
  private val endedPipes = ConcurrentHashMap.newKeySet<String>()

  fun end(pipe: String) {
    endedPipes.add(pipe)
  }

  fun ended(pipe: String): Boolean = endedPipes.contains(pipe)

  fun make() {
    for (path in pipes) {
      File(path).parentFile?.mkdirs()
      File(path).delete()
      Os.mkfifo(path, 0x180) // 0600
    }
  }

  fun delete() {
    for (path in pipes) File(path).delete()
  }
}

internal object PipeRuns {
  private val runs = ConcurrentHashMap<String, PipeRun>()

  fun make(runId: String, pipes: List<String>) {
    val run = PipeRun(pipes)
    run.make()
    runs.put(runId, run)?.let { old ->
      old.cancelled = true
    }
  }

  fun get(runId: String): PipeRun = runs[runId] ?: throw IllegalStateException("No run $runId: make it first")

  fun end(runId: String, pipe: String) {
    runs[runId]?.end(pipe)
  }

  fun cancel(runId: String) {
    runs[runId]?.cancelled = true
  }

  fun release(runId: String) {
    runs.remove(runId)?.delete()
  }

  fun cancelAll() {
    for (run in runs.values) run.cancelled = true
  }
}

private fun waitFor(fd: FileDescriptor, events: Int) {
  val poll = StructPollfd()
  poll.fd = fd
  poll.events = events.toShort()
  try {
    Os.poll(arrayOf(poll), WAIT_MS)
  } catch (error: ErrnoException) {
    if (error.errno != OsConstants.EINTR) throw error
  }
}

/**
 * The reading end of a pipe an ffmpeg writes into, opened at once (without waiting for the writer,
 * so that an ffmpeg that opens its output later, or never, holds nothing up). The pipe has ended when
 * ffmpeg has closed it after opening it, or when JS says that the ffmpeg has ended.
 */
internal class PipeReader(private val run: PipeRun, private val path: String) : AutoCloseable {
  private val fd: FileDescriptor = Os.open(path, OsConstants.O_RDONLY or OsConstants.O_NONBLOCK, 0)
  private var writerSeen = false
  private var finished = false

  /** Fill `buffer` whole; false when the pipe ends first. Cancelled once the run is. */
  fun readFully(buffer: ByteArray): Boolean {
    var have = 0
    while (have < buffer.size) {
      val got = read(buffer, have, buffer.size - have, honourCancel = true)
      if (got <= 0) return false
      have += got
    }
    return true
  }

  /**
   * Read and drop the rest, until the pipe ends: an ffmpeg stopped while it writes (cancelled, or no
   * longer needed) has to get its last writes out to see that it was stopped.
   */
  fun drain() {
    val scrap = ByteArray(1 shl 16)
    while (read(scrap, 0, scrap.size, honourCancel = false) > 0) {
      // dropped
    }
  }

  /** Some bytes; 0 at the pipe's end. */
  private fun read(buffer: ByteArray, offset: Int, length: Int, honourCancel: Boolean): Int {
    while (true) {
      if (finished) return 0
      if (honourCancel && run.cancelled) throw Cancelled()
      // Whether ffmpeg had ended before this read: then what the read doesn't find never comes.
      val ended = run.ended(path)
      try {
        val got = Os.read(fd, buffer, offset, length)
        if (got > 0) {
          writerSeen = true
          return got
        }
        // No writer: ffmpeg has closed the pipe, or hasn't opened it yet.
        if (writerSeen || ended) {
          finished = true
          return 0
        }
        Thread.sleep(OPEN_RETRY_MS)
      } catch (error: ErrnoException) {
        when (error.errno) {
          OsConstants.EAGAIN -> {
            writerSeen = true
            if (ended) {
              finished = true
              return 0
            }
            waitFor(fd, OsConstants.POLLIN)
          }
          OsConstants.EINTR -> Unit
          else -> throw error
        }
      }
    }
  }

  override fun close() {
    try {
      Os.close(fd)
    } catch (_: ErrnoException) {
    }
  }
}

/**
 * The writing end of a pipe an ffmpeg reads from, opened once the ffmpeg has opened its end (until
 * then, or once the ffmpeg has ended, a write waits or fails).
 */
internal class PipeWriter(private val run: PipeRun, private val path: String) : AutoCloseable {
  private var fd: FileDescriptor? = null

  /** Write all of `bytes`. PipeClosed when the ffmpeg reading it has gone; Cancelled once the run is. */
  fun write(bytes: ByteArray) {
    val out = open(honourCancel = true) ?: throw PipeClosed("ffmpeg ended before it read the Matte")
    var offset = 0
    while (offset < bytes.size) {
      if (run.cancelled) throw Cancelled()
      try {
        offset += Os.write(out, bytes, offset, bytes.size - offset)
      } catch (error: ErrnoException) {
        when (error.errno) {
          OsConstants.EAGAIN -> {
            if (run.ended(path)) throw PipeClosed("ffmpeg ended before it read the whole Matte")
            waitFor(out, OsConstants.POLLOUT)
          }
          OsConstants.EINTR -> Unit
          OsConstants.EPIPE -> throw PipeClosed("ffmpeg stopped reading the Matte")
          else -> throw error
        }
      }
    }
  }

  /** The open end, opened now if need be; null once the ffmpeg has ended without opening its own. */
  private fun open(honourCancel: Boolean): FileDescriptor? {
    fd?.let { return it }
    while (true) {
      if (honourCancel && run.cancelled) throw Cancelled()
      val ended = run.ended(path)
      try {
        val opened = Os.open(path, OsConstants.O_WRONLY or OsConstants.O_NONBLOCK, 0)
        fd = opened
        return opened
      } catch (error: ErrnoException) {
        // ENXIO: nobody reads it yet.
        if (error.errno != OsConstants.ENXIO && error.errno != OsConstants.EINTR) throw error
      }
      if (ended) return null
      Thread.sleep(OPEN_RETRY_MS)
    }
  }

  /**
   * Close the pipe: the ffmpeg reading it sees its end. Opened first if it never was, so that an
   * ffmpeg still opening its end (which waits for a writer) isn't left waiting.
   */
  override fun close() {
    val out = fd ?: open(honourCancel = false)
    fd = null
    if (out != null) {
      try {
        Os.close(out)
      } catch (_: ErrnoException) {
      }
    }
  }
}
