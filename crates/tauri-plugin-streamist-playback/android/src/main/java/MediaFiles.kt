package app.streamist.playback

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceException
import androidx.media3.datasource.DataSpec
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.Executors

/** Whether this is the address of a file of the media store, with whom it is read for. */
internal val Uri.isMediaFile: Boolean
    get() = scheme == "https" && fragment != null

/**
 * The media store of the host, which finds a file on this device or fetches it, and holds the
 * credentials for that. An address is the file's own on the server, followed by the account and
 * the profile that it is read for: `https://…/media/audio/{id}#{account}/{profile}`.
 */
internal object MediaFiles {
    /** What the native methods answer in place of a size or a length. */
    const val END = -1
    private const val WAITING = -2
    private const val MISSING = -3

    /** How long a call waits before it returns to see whether the read is still wanted. */
    private const val WAIT_MILLIS = 200L

    init {
        System.loadLibrary("streamist_native_lib")
    }

    @JvmStatic
    private external fun start(context: Context, data: String, cache: String): Boolean

    @JvmStatic
    private external fun open(account: String, profile: String, path: String): Long

    @JvmStatic
    private external fun size(file: Long, waitMillis: Long): Long

    @JvmStatic
    private external fun read(
        file: Long,
        offset: Long,
        buffer: ByteArray,
        start: Int,
        length: Int,
        waitMillis: Long,
    ): Int

    @JvmStatic
    external fun close(file: Long)

    /**
     * Opens a file, which begins to arrive if it is not on this device. Not for the main thread:
     * where Android started only the service, and not the app, it has to open the store first.
     */
    fun open(context: Context, address: Uri): Long {
        val (account, profile) = address.fragment.orEmpty().split('/').takeIf { it.size == 2 }
            ?: throw IOException("Not a media address")
        val path = address.path.orEmpty()
        var file = open(account, profile, path)
        if (file == 0L &&
            start(context, context.dataDir.absolutePath, context.cacheDir.absolutePath)
        ) {
            file = open(account, profile, path)
        }
        if (file == 0L) throw IOException("The media store cannot open the file")
        return file
    }

    fun size(file: Long): Long = await { size(file, WAIT_MILLIS) }

    fun read(file: Long, offset: Long, buffer: ByteArray, start: Int, length: Int): Int =
        await { read(file, offset, buffer, start, length, WAIT_MILLIS).toLong() }.toInt()

    /**
     * Calls until there is an answer. The player interrupts a read that it no longer wants, which
     * native code does not notice.
     */
    private inline fun await(call: () -> Long): Long {
        while (true) {
            if (Thread.interrupted()) throw InterruptedIOException()
            val answer = call()
            when {
                answer >= END -> return answer
                answer == WAITING.toLong() -> continue
                answer == MISSING.toLong() -> throw FileNotFoundException("No such media file")
                else -> throw IOException("The media file could not be read")
            }
        }
    }
}

/** Reads a file of the media store for the player and the notification's artwork. */
@OptIn(UnstableApi::class)
internal class MediaFileDataSource(private val context: Context) :
    BaseDataSource(/* isNetwork= */ true) {
    private var address: Uri? = null
    private var file = 0L
    private var position = 0L
    private var left = 0L
    private var started = false

    override fun open(dataSpec: DataSpec): Long {
        transferInitializing(dataSpec)
        address = dataSpec.uri
        file = MediaFiles.open(context, dataSpec.uri)
        val size = MediaFiles.size(file)
        position = dataSpec.position
        if (position > size) {
            throw DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE)
        }
        left = size - position
        if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            left = left.coerceAtMost(dataSpec.length)
        }
        started = true
        transferStarted(dataSpec)
        return left
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (left == 0L) return C.RESULT_END_OF_INPUT
        val wanted = left.coerceAtMost(length.toLong()).toInt()
        val read = MediaFiles.read(file, position, buffer, offset, wanted)
        if (read == MediaFiles.END) return C.RESULT_END_OF_INPUT
        position += read
        left -= read
        bytesTransferred(read)
        return read
    }

    override fun getUri(): Uri? = address

    override fun close() {
        address = null
        if (file != 0L) {
            MediaFiles.close(file)
            file = 0L
        }
        if (started) {
            started = false
            transferEnded()
        }
    }

    class Factory(private val context: Context) : DataSource.Factory {
        override fun createDataSource(): DataSource = MediaFileDataSource(context)
    }
}

/**
 * Holds the files of the tracks in the player's list open. The player closes a file whenever it
 * jumps, and what has arrived of one that nobody reads is gone.
 */
internal class HeldMediaFiles(private val context: Context) {
    private val held = HashMap<Uri, Long>()

    /** Opening one may read from storage, which the main thread must not wait for. */
    private val executor = Executors.newSingleThreadExecutor()

    fun hold(addresses: Set<Uri>) = executor.execute {
        for (address in addresses - held.keys) {
            try {
                held[address] = MediaFiles.open(context, address)
            } catch (_: IOException) {
                // The player finds out when it reads the file.
            }
        }
        for (address in held.keys - addresses) {
            held.remove(address)?.let(MediaFiles::close)
        }
    }

    fun release() {
        hold(emptySet())
        executor.shutdown()
    }
}
