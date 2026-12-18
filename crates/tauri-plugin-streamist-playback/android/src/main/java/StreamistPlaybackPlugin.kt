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
    lateinit var source: String
    var title: String = ""
    var artist: String = ""
    var album: String = ""
    var artwork: String? = null
    var mediaType: String? = null
    var durationSeconds: Double = 0.0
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
            put("source", player.currentMediaItem?.localConfiguration?.uri?.toString())
            put("positionSeconds", player.currentPosition.toDouble() / 1000.0)
            put("durationSeconds", duration.toDouble() / 1000.0)
            put("volume", player.volume.toDouble())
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
            val metadata = MediaMetadata.Builder()
                .setTitle(args.media.title)
                .setArtist(args.media.artist)
                .setAlbumTitle(args.media.album)
                .apply { args.media.artwork?.let { setArtworkUri(Uri.parse(it)) } }
                .build()
            val item = MediaItem.Builder()
                .setUri(args.media.source)
                .setMediaId(args.media.source)
                .apply { args.media.mediaType?.takeIf { it.isNotBlank() }?.let { setMimeType(it) } }
                .setMediaMetadata(metadata)
                .build()
            controller.setMediaItem(item, (args.positionSeconds * 1000.0).toLong())
            controller.prepare()
            invoke.resolve(snapshot(controller))
        }
    }

    /**
     * Shows new metadata for the loaded track, such as artwork changed while it plays. The item
     * keeps its source, so the player goes on without loading it again.
     */
    @Command
    fun updateMetadata(invoke: Invoke) {
        val args = invoke.parseArgs(MetadataArgs::class.java)
        withController(invoke) { controller ->
            val current = controller.currentMediaItem
            if (current != null && current.mediaId == args.media.source) {
                val metadata = MediaMetadata.Builder()
                    .setTitle(args.media.title)
                    .setArtist(args.media.artist)
                    .setAlbumTitle(args.media.album)
                    .apply { args.media.artwork?.let { setArtworkUri(Uri.parse(it)) } }
                    .build()
                controller.replaceMediaItem(
                    controller.currentMediaItemIndex,
                    current.buildUpon().setMediaMetadata(metadata).build(),
                )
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
            it.volume = args.volume.toFloat().coerceIn(0f, 1f)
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
