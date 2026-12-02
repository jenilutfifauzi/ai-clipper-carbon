package expo.modules.gallery

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.system.ErrnoException
import android.system.OsConstants
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

private const val BUFFER_BYTES = 256 * 1024

/**
 * A video saved to the phone's gallery, through MediaStore (Android 10 and later, where that needs
 * no permission). expo-media-library's saveToLibraryAsync does the same with one FileChannel
 * transfer, which fails on some phones ("Unable to copy file into external storage", its reason
 * dropped) and leaves a pending entry behind; here the file is copied through a buffer, a failure
 * says why, and its entry is removed.
 */
class GalleryModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Gallery")

    Constant("supported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }

    AsyncFunction("saveVideoAsync") { path: String, name: String ->
      val context = appContext.reactContext ?: throw CodedException("E_SAVE", "The app isn't running.", null)
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
        throw CodedException("E_SAVE", "Saving to the gallery this way needs Android 10 or later.", null)
      }
      save(context, sourceFile(path), name)
    }
  }

  private fun sourceFile(path: String): File =
    if (path.startsWith("file:")) File(Uri.parse(path).path ?: path) else File(path)

  private fun save(context: Context, source: File, name: String) {
    if (!source.isFile) throw CodedException("E_SAVE", "The video to save is missing: ${source.path}", null)
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, mimeType(name))
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DCIM)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val collection = MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val entry = try {
      resolver.insert(collection, values)
    } catch (error: Throwable) {
      throw failure(error)
    } ?: throw CodedException("E_SAVE", "The gallery didn't take a new video.", null)
    try {
      val output = resolver.openOutputStream(entry) ?: throw IllegalStateException("The gallery's new video couldn't be opened.")
      output.use { target ->
        source.inputStream().use { input ->
          val buffer = ByteArray(BUFFER_BYTES)
          while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            target.write(buffer, 0, read)
          }
        }
      }
      resolver.update(entry, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    } catch (error: Throwable) {
      try {
        resolver.delete(entry, null, null)
      } catch (_: Throwable) {
      }
      throw failure(error)
    }
  }

  private fun mimeType(name: String): String =
    when (name.substringAfterLast('.', "").lowercase()) {
      "mov" -> "video/quicktime"
      "m4v" -> "video/x-m4v"
      "webm" -> "video/webm"
      "mkv" -> "video/x-matroska"
      else -> "video/mp4"
    }

  /** `error` as what the app shows: a full storage said so, anything else with its own words. */
  private fun failure(error: Throwable): CodedException {
    var cause: Throwable? = error
    while (cause != null) {
      val full = cause is ErrnoException && cause.errno == OsConstants.ENOSPC
      if (full || cause.message.orEmpty().let { it.contains("ENOSPC") || it.contains("No space left") }) {
        return CodedException("E_NO_SPACE", "The phone's storage is full.", null)
      }
      cause = cause.cause
    }
    val reason = generateSequence(error) { it.cause }.mapNotNull { it.message }.distinct().joinToString(": ")
    return CodedException("E_SAVE", reason.ifEmpty { error.javaClass.simpleName }, null)
  }
}
