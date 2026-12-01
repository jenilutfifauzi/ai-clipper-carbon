package expo.modules.kokorotts

import android.system.Os
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream

private const val BLOCK = 512

/** The archive can't be unpacked: a broken or unsupported tar (tarfile.TarError on the server). */
internal class UnpackFailed(message: String) : Exception(message)

/** A member whose path or link would lead out of the folder (or that isn't a file, folder or link). */
internal class OutsideMember(val member: String) : Exception(member)

/**
 * A .tar.bz2 unpacked into a folder, as backend/app/kokoro.py's `_install` does with tarfile and its
 * "data" filter: every member a relative path with no `..`, a file, folder, symbolic or hard link, and
 * a link that leads nowhere outside the folder. The server checks every member before unpacking any;
 * a bzip2 stream is read once here, so a member is checked as it comes and a refusal stops there: the
 * caller unpacks into a staging folder and deletes it on any failure, so that, as on the server,
 * nothing is installed. Reads ustar, GNU (long names, `L`/`K`) and pax (`x`) headers.
 */
internal class TarUnpacker(private val archive: File, folder: File, private val cancelled: () -> Boolean) {
  private val root: File = folder.canonicalFile

  fun unpack() {
    root.mkdirs()
    BufferedInputStream(FileInputStream(archive), 1 shl 16).use { raw ->
      BZip2CompressorInputStream(raw, true).use { bzip2 ->
        read(BufferedInputStream(bzip2, 1 shl 16))
      }
    }
  }

  private fun read(input: InputStream) {
    val header = ByteArray(BLOCK)
    var longName: String? = null
    var longLink: String? = null
    var paxPath: String? = null
    var paxLink: String? = null
    var paxSize: Long? = null
    while (true) {
      if (cancelled()) throw Cancelled()
      if (!readBlock(input, header)) return
      if (header.all { it.toInt() == 0 }) return
      checkSum(header)
      val type = header[156].toInt().toChar()
      val ustar = string(header, 257, 6) == "ustar"
      val prefix = if (ustar && header[263].toInt() == '0'.code) string(header, 345, 155) else ""
      val headerName = if (prefix.isEmpty()) string(header, 0, 100) else "$prefix/${string(header, 0, 100)}"
      val size = paxSize ?: number(header, 124, 12)
      when (type) {
        'L' -> {
          longName = text(input, size)
          continue
        }
        'K' -> {
          longLink = text(input, size)
          continue
        }
        'x' -> {
          val records = pax(text(input, size))
          records["path"]?.let { paxPath = it }
          records["linkpath"]?.let { paxLink = it }
          records["size"]?.let { paxSize = it.toLongOrNull() ?: throw UnpackFailed("a pax header's size isn't a number") }
          continue
        }
        'g' -> {
          skip(input, padded(size))
          continue
        }
      }
      val name = paxPath ?: longName ?: headerName
      val link = paxLink ?: longLink ?: string(header, 157, 100)
      longName = null
      longLink = null
      paxPath = null
      paxLink = null
      paxSize = null
      val target = inside(name)
      when (type) {
        '0', '\u0000', '7' -> {
          if (target == null) throw OutsideMember(name)
          target.parentFile?.mkdirs()
          if (target.isDirectory) target.deleteRecursively()
          BufferedOutputStream(FileOutputStream(target), 1 shl 16).use { output -> copy(input, output, size) }
          skip(input, padded(size) - size)
        }
        '5' -> {
          // The folder itself ("./" or the archive's root) is no member to make.
          target?.mkdirs()
          skip(input, padded(size))
        }
        '2' -> {
          if (target == null || link.startsWith("/") || !leadsInside(target.parentFile ?: root, link)) throw OutsideMember(name)
          target.parentFile?.mkdirs()
          if (target.exists()) target.delete()
          Os.symlink(link, target.path)
          skip(input, padded(size))
        }
        '1' -> {
          val linked = inside(link)
          if (target == null || linked == null || !linked.isFile) throw OutsideMember(name)
          target.parentFile?.mkdirs()
          linked.copyTo(target, overwrite = true)
          skip(input, padded(size))
        }
        else -> throw OutsideMember(name)
      }
    }
  }

  /**
   * Where member `name` goes: null for the folder itself; OutsideMember for an absolute path or one
   * with `..`.
   */
  private fun inside(name: String): File? {
    if (name.startsWith("/")) throw OutsideMember(name)
    val parts = name.split('/').filter { it.isNotEmpty() && it != "." }
    if (parts.any { it == ".." }) throw OutsideMember(name)
    if (parts.isEmpty()) return null
    val file = File(root, parts.joinToString("/"))
    if (!file.canonicalPath.startsWith(root.path + File.separator)) throw OutsideMember(name)
    return file
  }

  /** Whether `link`, read from `from`, stays in the folder (tarfile's data filter for a symlink). */
  private fun leadsInside(from: File, link: String): Boolean {
    var at = from.canonicalFile
    for (part in link.split('/')) {
      when (part) {
        "", "." -> {}
        ".." -> at = at.parentFile ?: return false
        else -> at = File(at, part)
      }
    }
    return at.path == root.path || at.path.startsWith(root.path + File.separator)
  }

  private fun readBlock(input: InputStream, block: ByteArray): Boolean {
    var got = 0
    while (got < BLOCK) {
      val read = input.read(block, got, BLOCK - got)
      if (read < 0) {
        if (got == 0) return false
        throw UnpackFailed("the archive ends inside a header")
      }
      got += read
    }
    return true
  }

  private fun checkSum(header: ByteArray) {
    val stored = number(header, 148, 8)
    var unsigned = 0L
    var signed = 0L
    for (i in 0 until BLOCK) {
      val byte = if (i in 148 until 156) ' '.code.toByte() else header[i]
      unsigned += byte.toInt() and 0xff
      signed += byte.toInt()
    }
    if (stored != unsigned && stored != signed) throw UnpackFailed("a header's checksum is wrong")
  }

  private fun copy(input: InputStream, output: BufferedOutputStream, size: Long) {
    val buffer = ByteArray(1 shl 16)
    var left = size
    while (left > 0) {
      if (cancelled()) throw Cancelled()
      val read = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
      if (read < 0) throw UnpackFailed("the archive ends inside a file")
      output.write(buffer, 0, read)
      left -= read
    }
  }

  private fun skip(input: InputStream, count: Long) {
    val buffer = ByteArray(BLOCK)
    var left = count
    while (left > 0) {
      val read = input.read(buffer, 0, minOf(BLOCK.toLong(), left).toInt())
      if (read < 0) throw EOFException("the archive ends early")
      left -= read
    }
  }

  private fun text(input: InputStream, size: Long): String {
    if (size < 0 || size > (1 shl 20)) throw UnpackFailed("a header record is $size bytes long")
    val bytes = ByteArray(size.toInt())
    var got = 0
    while (got < bytes.size) {
      val read = input.read(bytes, got, bytes.size - got)
      if (read < 0) throw UnpackFailed("the archive ends inside a header record")
      got += read
    }
    skip(input, padded(size) - size)
    val end = bytes.indexOf(0.toByte()).let { if (it < 0) bytes.size else it }
    return String(bytes, 0, end, Charsets.UTF_8)
  }

  /** A pax header's records: "<length> <key>=<value>\n", one after another. */
  private fun pax(records: String): Map<String, String> {
    val bytes = records.toByteArray(Charsets.UTF_8)
    val found = mutableMapOf<String, String>()
    var at = 0
    while (at < bytes.size) {
      val space = (at until bytes.size).firstOrNull { bytes[it] == ' '.code.toByte() } ?: break
      val length = String(bytes, at, space - at, Charsets.US_ASCII).toIntOrNull() ?: throw UnpackFailed("a pax record has no length")
      if (length <= 0 || at + length > bytes.size) throw UnpackFailed("a pax record's length is wrong")
      val record = String(bytes, space + 1, at + length - space - 2, Charsets.UTF_8)
      val equals = record.indexOf('=')
      if (equals > 0) found[record.substring(0, equals)] = record.substring(equals + 1)
      at += length
    }
    return found
  }

  private fun padded(size: Long): Long = (size + BLOCK - 1) / BLOCK * BLOCK

  private fun string(header: ByteArray, offset: Int, length: Int): String {
    var end = offset
    while (end < offset + length && header[end].toInt() != 0) end++
    return String(header, offset, end - offset, Charsets.UTF_8)
  }

  /** A header's number: octal digits (spaces and NULs around them), or GNU's base-256. */
  private fun number(header: ByteArray, offset: Int, length: Int): Long {
    if (header[offset].toInt() and 0x80 != 0) {
      var value = (header[offset].toInt() and 0x7f).toLong()
      for (i in offset + 1 until offset + length) value = (value shl 8) or (header[i].toLong() and 0xff)
      return value
    }
    val digits = string(header, offset, length).trim { it == ' ' || it == '\u0000' }
    if (digits.isEmpty()) return 0
    return digits.toLongOrNull(8) ?: throw UnpackFailed("a header's number isn't octal")
  }
}
