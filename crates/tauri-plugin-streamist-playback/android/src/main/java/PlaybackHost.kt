package app.streamist.playback

import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * The host in Rust, which decides what plays, on which device, and what the account hears of it.
 * It has the service carry that out with [run], and hears what becomes of it with [tell]. Neither
 * needs a window. All but [run] is for the main thread.
 */
internal object PlaybackHost {
    private val main = Handler(Looper.getMainLooper())

    /** Has the service run for the host, once the host asked for it. */
    private var controller: ListenableFuture<MediaController>? = null

    /** Counts the snapshots, for as long as the process may tell them. */
    private var sequence = 0L

    /** How the device is connected, which the host may not have heard. */
    private var network: String? = null

    /** Whether the host listens, and so decides about whatever the player cannot by itself. */
    var attached = false
        private set

    /** Whether the system's controls only ask the host, because another device plays. */
    var forward = false
        private set

    init {
        System.loadLibrary("streamist_native_lib")
    }

    @JvmStatic
    private external fun begin(context: Context, data: String, cache: String): Boolean

    @JvmStatic
    private external fun tell(event: String, payload: String)

    @JvmStatic
    private external fun answer(call: Long, result: String, failed: Boolean)

    /**
     * Starts the host, unless it runs. Not for the main thread: where Android started only the
     * service, and not the app, it has to open its files first.
     */
    fun begin(context: Context): Boolean =
        begin(context, context.dataDir.absolutePath, context.cacheDir.absolutePath)

    fun beginSoon(context: Context) {
        thread(name = "playback-host") { begin(context) }
    }

    /** Asks for "play", "pause", "next" or "previous". */
    fun request(name: String) = event(name, null)

    /** The player plays, stopped, or went on into another track. */
    fun changed(service: PlaybackService) = event("state", service)

    /** The current track cannot play. */
    fun failed() = event("error", null)

    /** The system's controls moved the position. */
    fun seeked(service: PlaybackService) = event("seeked", service)

    /** The user closed the app, which may be to stop the music too. */
    fun closed() = event("closed", null)

    /** How the device is connected, as browsers name it. */
    fun network(online: Boolean, type: String) {
        network = JSONObject().put("online", online).put("type", type).toString()
        tellNetwork()
    }

    private fun tellNetwork() {
        if (attached) network?.let { tell("network", it) }
    }

    private fun event(name: String, service: PlaybackService?) {
        if (attached) tell(name, service?.let { snapshot(it).toString() } ?: "null")
    }

    /**
     * The host calls it from any thread, and hears of the end with [answer]. `account` is the one
     * that the service last had a track of.
     */
    @JvmStatic
    fun run(context: Context, call: Long, command: String, account: String?, args: String) {
        main.post {
            withService(context) { service ->
                val result = try {
                    obey(service.getOrThrow(), command, account, JSONObject(args))
                } catch (error: Exception) {
                    answer(call, error.message ?: error.toString(), true)
                    return@withService
                }
                answer(call, result.toString(), false)
            }
        }
    }

    private fun withService(context: Context, action: (Result<PlaybackService>) -> Unit) {
        PlaybackService.current()?.let {
            action(Result.success(it))
            return
        }
        // One that is done was for a service that has ended since.
        val connecting = controller?.takeUnless { it.isDone } ?: run {
            controller?.let(MediaController::releaseFuture)
            val token = SessionToken(context, ComponentName(context, PlaybackService::class.java))
            MediaController.Builder(context, token).buildAsync().also { controller = it }
        }
        connecting.addListener(
            {
                action(
                    runCatching {
                        connecting.get()
                        PlaybackService.current() ?: error("The playback service did not start")
                    },
                )
            },
            main::post,
        )
    }

    private fun obey(
        service: PlaybackService,
        command: String,
        account: String?,
        args: JSONObject,
    ): JSONObject {
        when (command) {
            "attach" -> {
                attached = true
                forward = args.getBoolean("forward")
                tellNetwork()
                service.controlsChanged()
            }
            "load" -> service.load(
                PlaybackMedia(args.getJSONObject("media")).item(),
                milliseconds(args),
                checkNotNull(account),
            )
            "setVolume" -> service.setVolume(args.getDouble("volume").toFloat())
            "clear" -> service.clear()
            "end" -> {
                // The host has nothing open any more. A headset may have the service start over.
                attached = false
                forward = false
                controller?.let(MediaController::releaseFuture)
                controller = null
                service.end()
            }
            else -> {
                // The service may be a new one, which has nothing loaded yet.
                service.restoreSavedPlayback(account)
                when (command) {
                    "state" -> {}
                    "play" -> service.play()
                    "pause" -> service.player.pause()
                    "seek" -> service.player.seekTo(milliseconds(args))
                    "setNext" -> service.setNext(
                        args.optJSONObject("media")?.let { PlaybackMedia(it).item() },
                    )
                    "updateMetadata" ->
                        service.updateMetadata(PlaybackMedia(args.getJSONObject("media")))
                    else -> error("Unknown command $command")
                }
            }
        }
        return snapshot(service)
    }

    private fun milliseconds(args: JSONObject) =
        (args.getDouble("positionSeconds") * 1000.0).toLong()

    private fun snapshot(service: PlaybackService): JSONObject {
        val player = service.player
        val item = player.currentMediaItem
        val duration = player.duration.takeUnless { it == C.TIME_UNSET } ?: 0L
        return JSONObject()
            .put("item", item?.mediaId ?: JSONObject.NULL)
            .put(
                "source",
                // The address as the host gave it, without whom it is read for.
                item?.localConfiguration?.uri?.toString()?.substringBefore('#') ?: JSONObject.NULL,
            )
            .put("positionSeconds", player.currentPosition / 1000.0)
            .put("durationSeconds", duration / 1000.0)
            .put("volume", service.volume.toDouble())
            .put("playing", service.playing)
            .put("sequence", ++sequence)
    }
}
