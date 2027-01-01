package app.streamist.playback

import android.app.Activity
import android.app.Application
import android.content.ComponentName
import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.media3.common.C
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * JNI bridge to the Rust playback host, which owns queue state, device routing, and account sync.
 * The host dispatches commands to [PlaybackService] via [run] and receives state events via [tell].
 * Works without an active UI window. All members except [run] must be called on the main thread.
 */
internal object PlaybackHost {
    private val main = Handler(Looper.getMainLooper())

    /** Active MediaController binding used to start and retain [PlaybackService] for the host. */
    private var controller: ListenableFuture<MediaController>? = null

    /** Monotonic counter for playback state snapshots emitted during this process lifetime. */
    private var sequence = 0L

    /** Latest serialized network connectivity payload, cached until the host attaches. */
    private var network: String? = null

    /** Whether the Rust host is attached and handling queue/remote decisions. */
    var attached = false
        private set

    /** Whether system media controls should forward all actions to the host (remote playback). */
    var forward = false
        private set

    /** Metadata and state of the track currently playing on a remote device. */
    var remote: RemoteTrack? = null
        private set

    /**
     * Whether the user dismissed the notification or closed the app while idle locally. Keeps the
     * notification hidden until local playback resumes or the user returns to the app.
     */
    var hidden = false

    private val returns = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStarted(activity: Activity) {
            if (!hidden) {
                return
            }
            hidden = false
            if (attached) {
                withService(activity.applicationContext) { it.getOrNull()?.controlsChanged() }
            }
        }

        override fun onActivityCreated(activity: Activity, state: Bundle?) {}
        override fun onActivityResumed(activity: Activity) {}
        override fun onActivityPaused(activity: Activity) {}
        override fun onActivityStopped(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {}
    }
    private var watching = false

    init {
        System.loadLibrary("streamist_native_lib")
    }

    @JvmStatic
    private external fun begin(context: Context, data: String, cache: String): Boolean

    @JvmStatic
    private external fun tell(event: String, payload: String)

    @JvmStatic
    private external fun openPage(path: String)

    @JvmStatic
    private external fun answer(call: Long, result: String, failed: Boolean)

    /**
     * Initializes the Rust playback host if not already running. Must not be called on the main
     * thread: when Android starts only the background service, this opens local data files first.
     */
    fun begin(context: Context): Boolean =
        begin(context, context.dataDir.absolutePath, context.cacheDir.absolutePath)

    fun beginSoon(context: Context) {
        thread(name = "playback-host") { begin(context) }
    }

    /**
     * Sends a transport command ("play", "pause", "next", "previous", "transfer" to take over
     * playback locally, or "stop" to transfer locally in a paused state).
     */
    fun request(name: String) = event(name, null)

    /** Requests transferring playback to another device ID. */
    fun transferTo(device: String) {
        if (attached) {
            tell("transfer", JSONObject.quote(device))
        }
    }

    /** Requests seeking the active playback device to `positionMs`. */
    fun seekTo(positionMs: Long) {
        if (attached) {
            tell("seek", (positionMs / 1000.0).toString())
        }
    }

    /** Requests setting the active playback device's volume (normalized 0.0 to 1.0). */
    fun setVolume(volume: Double) {
        if (attached) {
            tell("volume", volume.toString())
        }
    }

    /** Reports a player state or track transition to the host. */
    fun changed(service: PlaybackService) = event("state", service)

    /** Reports a playback error on the current track to the host. */
    fun failed() = event("error", null)

    /** Reports a seek initiated from system media controls to the host. */
    fun seeked(service: PlaybackService) = event("seeked", service)

    /** Shows the page at `path` in the app's window, or in the one that is about to open. */
    fun open(path: String) = openPage(path)

    /** Reports that the app task was closed by the user. */
    fun closed() = event("closed", null)

    /** Reports network connectivity status using browser-style connection type names. */
    fun network(online: Boolean, type: String) {
        network = JSONObject().put("online", online).put("type", type).toString()
        tellNetwork()
    }

    private fun tellNetwork() {
        if (attached) {
            network?.let { tell("network", it) }
        }
    }

    private fun event(name: String, service: PlaybackService?) {
        if (attached) {
            tell(name, service?.let { snapshot(it).toString() } ?: "null")
        }
    }

    /**
     * Entry point called from Rust on any thread; dispatches to the main thread and completes via
     * [answer]. `account` identifies the account associated with the service's current/saved track.
     */
    @JvmStatic
    fun run(context: Context, call: Long, command: String, account: String?, args: String) {
        main.post {
            if (!watching) {
                watching = true
                (context.applicationContext as Application)
                    .registerActivityLifecycleCallbacks(returns)
            }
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
        // A completed future belonged to a previous service instance that has since stopped.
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
                remote = args.optJSONObject("remote")?.let(::RemoteTrack)
                service.controlsChanged()
            }
            "offer" -> {
                val outputs = args.getJSONArray("outputs")
                OutputDevices.offer(
                    service.applicationContext,
                    List(outputs.length()) { Output(outputs.getJSONObject(it)) },
                )
            }
            "load" -> service.load(
                PlaybackMedia(args.getJSONObject("media")).item(),
                milliseconds(args),
                checkNotNull(account),
            )
            "setVolume" -> service.setVolume(args.getDouble("volume").toFloat())
            "clear" -> service.clear()
            "end" -> {
                // Host disconnected; a headset button may restart the service later.
                attached = false
                forward = false
                remote = null
                OutputDevices.offer(service.applicationContext, emptyList())
                controller?.let(MediaController::releaseFuture)
                controller = null
                service.end()
            }
            else -> {
                // Service may have just started with no media loaded yet.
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
                // Original server URL without the `#account/profile` media-store fragment.
                item?.localConfiguration?.uri?.toString()?.substringBefore('#') ?: JSONObject.NULL,
            )
            .put("positionSeconds", player.currentPosition / 1000.0)
            .put("durationSeconds", duration / 1000.0)
            .put("volume", service.volume.toDouble())
            .put("playing", service.playing)
            .put("sequence", ++sequence)
    }
}
