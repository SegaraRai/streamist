package app.streamist.playback

import android.app.Activity
import android.content.ComponentName
import android.net.Uri
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.common.util.concurrent.ListenableFuture

@InvokeArg
class PlaybackMediaArg {
    /** Names this load or reservation; the same source may play twice in a row. */
    lateinit var item: String
    lateinit var source: String
    var title: String = ""
    var artist: String = ""
    var album: String = ""
    var artwork: String? = null
    var mediaType: String? = null
    var durationSeconds: Double = 0.0
    /** What the volume is multiplied by while this plays, to even out loudness. */
    var gain: Double? = null

    fun metadata(): MediaMetadata = MediaMetadata.Builder()
        .setTitle(title)
        .setArtist(artist)
        .setAlbumTitle(album)
        .setExtras(gainExtras((gain ?: 1.0).toFloat()))
        .apply { artwork?.let { setArtworkUri(Uri.parse(it)) } }
        .build()

    fun mediaItem(): MediaItem = MediaItem.Builder()
        .setUri(source)
        .setMediaId(item)
        .apply { mediaType?.takeIf { it.isNotBlank() }?.let { setMimeType(it) } }
        .setMediaMetadata(metadata())
        .build()
}

@InvokeArg
class LoadArgs {
    lateinit var media: PlaybackMediaArg
    lateinit var accessToken: String
    lateinit var origin: String
    lateinit var account: String
    var positionSeconds: Double = 0.0
}

@InvokeArg
class NextArgs {
    var media: PlaybackMediaArg? = null
}

@InvokeArg
class MetadataArgs {
    lateinit var media: PlaybackMediaArg
}

@InvokeArg
class SeekArgs {
    var positionSeconds: Double = 0.0
}

@InvokeArg
class VolumeArgs {
    var volume: Double = 1.0
}

@InvokeArg
class TokenArgs {
    lateinit var accessToken: String
    lateinit var origin: String
    lateinit var account: String
}

@TauriPlugin
class StreamistPlaybackPlugin(private val activity: Activity) : Plugin(activity) {
    private lateinit var controllerFuture: ListenableFuture<MediaController>

    override fun load(webView: android.webkit.WebView) {
        super.load(webView)
        val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
        controllerFuture = MediaController.Builder(activity, token).buildAsync()
    }

    private fun withController(invoke: Invoke, action: (MediaController) -> Unit) {
        controllerFuture.addListener(
            {
                try {
                    action(controllerFuture.get())
                } catch (error: Exception) {
                    invoke.reject(error.message ?: "Unable to connect to playback service")
                }
            },
            ContextCompat.getMainExecutor(activity),
        )
    }

    private fun snapshot(player: Player): JSObject {
        val duration = player.duration.takeUnless { it == C.TIME_UNSET } ?: 0L
        return JSObject().apply {
            put("item", player.currentMediaItem?.mediaId)
            put("source", player.currentMediaItem?.localConfiguration?.uri?.toString())
            put("positionSeconds", player.currentPosition.toDouble() / 1000.0)
            put("durationSeconds", duration.toDouble() / 1000.0)
            put("volume", (PlaybackService.current()?.volume ?: 1f).toDouble())
            put("playing", player.isPlaying)
        }
    }

    @Command
    fun state(invoke: Invoke) = withController(invoke) {
        PlaybackService.current()?.restoreSavedPlayback()
        invoke.resolve(snapshot(it))
    }

    @Command
    fun load(invoke: Invoke) {
        val args = invoke.parseArgs(LoadArgs::class.java)
        withController(invoke) { controller ->
            PlaybackService.current()?.setAccessToken(args.accessToken, args.origin, args.account)
                ?: throw IllegalStateException("Playback service is not ready")
            controller.setMediaItem(args.media.mediaItem(), (args.positionSeconds * 1000.0).toLong())
            controller.prepare()
            invoke.resolve(snapshot(controller))
        }
    }

    /** Has a track follow the loaded one without a gap, or nothing. */
    @Command
    fun setNext(invoke: Invoke) {
        val args = invoke.parseArgs(NextArgs::class.java)
        withController(invoke) { controller ->
            if (controller.currentMediaItem != null) {
                val next = controller.currentMediaItemIndex + 1
                controller.removeMediaItems(next, controller.mediaItemCount)
                args.media?.let { controller.addMediaItem(it.mediaItem()) }
            }
            invoke.resolve(snapshot(controller))
        }
    }

    /**
     * Takes new metadata or gain for the loaded or the reserved track, such as artwork changed
     * while it plays. The item keeps its source, so the player goes on without loading it again.
     */
    @Command
    fun updateMetadata(invoke: Invoke) {
        val args = invoke.parseArgs(MetadataArgs::class.java)
        withController(invoke) { controller ->
            for (index in 0 until controller.mediaItemCount) {
                val item = controller.getMediaItemAt(index)
                if (item.mediaId == args.media.item) {
                    controller.replaceMediaItem(
                        index,
                        item.buildUpon().setMediaMetadata(args.media.metadata()).build(),
                    )
                }
            }
            invoke.resolve(snapshot(controller))
        }
    }

    @Command
    fun play(invoke: Invoke) {
        val args = invoke.parseArgs(TokenArgs::class.java)
        withController(invoke) {
            PlaybackService.current()?.setAccessToken(args.accessToken, args.origin, args.account)
                ?: throw IllegalStateException("Playback service is not ready")
            it.play()
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun setToken(invoke: Invoke) {
        val args = invoke.parseArgs(TokenArgs::class.java)
        withController(invoke) {
            PlaybackService.current()?.setAccessToken(args.accessToken, args.origin, args.account)
                ?: throw IllegalStateException("Playback service is not ready")
            // Keep every state-bearing command on the same JSON contract. Returning an empty
            // JSObject here once broke Rust deserialization and stopped Android state polling.
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun pause(invoke: Invoke) = withController(invoke) {
        it.pause()
        invoke.resolve(snapshot(it))
    }

    @Command
    fun seek(invoke: Invoke) {
        val args = invoke.parseArgs(SeekArgs::class.java)
        withController(invoke) {
            it.seekTo((args.positionSeconds * 1000.0).toLong())
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        withController(invoke) {
            PlaybackService.current()?.setVolume(args.volume.toFloat())
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun clear(invoke: Invoke) = withController(invoke) {
        it.stop()
        it.clearMediaItems()
        PlaybackService.current()?.clearGrant()
        invoke.resolve(snapshot(it))
    }
}
