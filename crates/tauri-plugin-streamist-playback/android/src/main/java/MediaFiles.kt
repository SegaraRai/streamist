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

/** Whether this URI addresses a file in the host media store (carrying account/profile fragment). */
internal val Uri.isMediaFile: Boolean
    get() = scheme == "https" && fragment != null

/**
 * JNI bridge to the Rust host's media store, which serves cached local files or downloads them
 * using stored credentials. URIs use the server path with the account and profile in the fragment:
 * `https://…/media/audio/{id}#{account}/{profile}`.
 */
internal object MediaFiles {
    /** Sentinel status codes returned by native methods instead of a byte count or size. */
    const val END = -1
    private const val WAITING = -2
    private const val MISSING = -3

    /** Polling timeout per native call so thread interruption can cancel an unwanted read. */
    private const val WAIT_MILLIS = 200L

    init {
        System.loadLibrary("streamist_native_lib")
    }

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
     * Opens a media store file, starting a download if it is not cached locally. Must not be called
     * on the main thread: when Android starts only the background service without the app UI, this
     * initializes the host media store first.
     */
    fun open(context: Context, address: Uri): Long {
        val (account, profile) = address.fragment.orEmpty().split('/').takeIf { it.size == 2 }
            ?: throw IOException("Not a media address")
        val path = address.path.orEmpty()
        var file = open(account, profile, path)
        if (file == 0L && PlaybackHost.begin(context)) {
            file = open(account, profile, path)
        }
        if (file == 0L) throw IOException("The media store cannot open the file")
        return file
    }

    fun size(file: Long): Long = await { size(file, WAIT_MILLIS) }

    fun read(file: Long, offset: Long, buffer: ByteArray, start: Int, length: Int): Int =
        await { read(file, offset, buffer, start, length, WAIT_MILLIS).toLong() }.toInt()

    /**
     * Retries the native call until data or an error is ready. ExoPlayer cancels reads via thread
     * interruption, which JNI code does not observe directly.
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

/** Media3 DataSource reading files from the host media store for audio playback and artwork. */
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
 * Keeps media store handles open for tracks currently in the player's playlist. ExoPlayer closes
 * its DataSource on seeks, and closing the last handle evicts an incomplete download.
 */
internal class HeldMediaFiles(private val context: Context) {
    private val held = HashMap<Uri, Long>()

    /** Opening a handle may perform storage I/O, so run off the main thread. */
    private val executor = Executors.newSingleThreadExecutor()

    fun hold(addresses: Set<Uri>) = executor.execute {
        for (address in addresses - held.keys) {
            try {
                held[address] = MediaFiles.open(context, address)
            } catch (_: IOException) {
                // Defer open errors until ExoPlayer actually reads the file.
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
