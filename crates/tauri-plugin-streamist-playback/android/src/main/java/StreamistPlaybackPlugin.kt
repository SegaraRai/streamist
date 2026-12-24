package app.streamist.playback

import android.app.Activity
import android.content.ComponentName
import android.net.Uri
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.session.MediaController
import androidx.media3.session.SessionToken
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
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
class AttachArgs {
    var forward: Boolean = false
    lateinit var events: Channel
}

@InvokeArg
class TokenArgs {
    lateinit var accessToken: String
    lateinit var origin: String
    lateinit var account: String
}

@TauriPlugin
class StreamistPlaybackPlugin(private val activity: Activity) : Plugin(activity) {
    /** Keeps the service running and reached; the page's commands go to its player directly. */
    private lateinit var controllerFuture: ListenableFuture<MediaController>
    private var events: Channel? = null
    private val page = object : ControlledPage {
        override fun request(name: String) = tell(name, null)

        override fun changed() = tellState("state")

        override fun seeked() = tellState("seeked")
    }

    override fun load(webView: android.webkit.WebView) {
        super.load(webView)
        val token = SessionToken(activity, ComponentName(activity, PlaybackService::class.java))
        controllerFuture = MediaController.Builder(activity, token).buildAsync()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        PlaybackService.current()?.detach(page)
    }

    private fun tellState(name: String) {
        PlaybackService.current()?.let { tell(name, snapshot(it)) }
    }

    private fun tell(name: String, snapshot: JSObject?) {
        events?.send(JSObject().apply {
            put("name", name)
            snapshot?.let { put("snapshot", it) }
        })
    }

    private fun withService(invoke: Invoke, action: (PlaybackService) -> Unit) {
        controllerFuture.addListener(
            {
                try {
                    controllerFuture.get()
                    action(
                        PlaybackService.current()
                            ?: throw IllegalStateException("Playback service is not ready"),
                    )
                } catch (error: Exception) {
                    invoke.reject(error.message ?: "Unable to connect to playback service")
                }
            },
            ContextCompat.getMainExecutor(activity),
        )
    }

    private fun snapshot(service: PlaybackService): JSObject {
        val player = service.player
        val duration = player.duration.takeUnless { it == C.TIME_UNSET } ?: 0L
        return JSObject().apply {
            put("item", player.currentMediaItem?.mediaId)
            put("source", player.currentMediaItem?.localConfiguration?.uri?.toString())
            put("positionSeconds", player.currentPosition.toDouble() / 1000.0)
            put("durationSeconds", duration.toDouble() / 1000.0)
            put("volume", service.volume.toDouble())
            put("playing", service.playing)
            put("sequence", ++sequence)
        }
    }

    /** Tells the page's events from now on, and whether the system's controls only ask it. */
    @Command
    fun attach(invoke: Invoke) {
        val args = invoke.parseArgs(AttachArgs::class.java)
        withService(invoke) {
            events = args.events
            it.attach(page, args.forward)
            invoke.resolve(JSObject())
        }
    }

    @Command
    fun state(invoke: Invoke) = withService(invoke) {
        it.restoreSavedPlayback()
        invoke.resolve(snapshot(it))
    }

    @Command
    fun load(invoke: Invoke) {
        val args = invoke.parseArgs(LoadArgs::class.java)
        withService(invoke) {
            it.setAccessToken(args.accessToken, args.origin, args.account)
            it.player.setMediaItem(args.media.mediaItem(), (args.positionSeconds * 1000.0).toLong())
            it.player.prepare()
            invoke.resolve(snapshot(it))
        }
    }

    /** Has a track follow the loaded one without a gap, or nothing. */
    @Command
    fun setNext(invoke: Invoke) {
        val args = invoke.parseArgs(NextArgs::class.java)
        withService(invoke) {
            val player = it.player
            if (player.currentMediaItem != null) {
                val next = player.currentMediaItemIndex + 1
                player.removeMediaItems(next, player.mediaItemCount)
                args.media?.let { media -> player.addMediaItem(media.mediaItem()) }
            }
            invoke.resolve(snapshot(it))
        }
    }

    /**
     * Takes new metadata or gain for the loaded or the reserved track, such as artwork changed
     * while it plays. The item keeps its source, so the player goes on without loading it again.
     */
    @Command
    fun updateMetadata(invoke: Invoke) {
        val args = invoke.parseArgs(MetadataArgs::class.java)
        withService(invoke) {
            val player = it.player
            for (index in 0 until player.mediaItemCount) {
                val item = player.getMediaItemAt(index)
                if (item.mediaId == args.media.item) {
                    player.replaceMediaItem(
                        index,
                        item.buildUpon().setMediaMetadata(args.media.metadata()).build(),
                    )
                }
            }
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun play(invoke: Invoke) {
        val args = invoke.parseArgs(TokenArgs::class.java)
        withService(invoke) {
            it.setAccessToken(args.accessToken, args.origin, args.account)
            it.player.play()
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun setToken(invoke: Invoke) {
        val args = invoke.parseArgs(TokenArgs::class.java)
        withService(invoke) {
            it.setAccessToken(args.accessToken, args.origin, args.account)
            // Keep every state-bearing command on the same JSON contract. Returning an empty
            // JSObject here once broke Rust deserialization and stopped Android state polling.
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun pause(invoke: Invoke) = withService(invoke) {
        it.player.pause()
        invoke.resolve(snapshot(it))
    }

    @Command
    fun seek(invoke: Invoke) {
        val args = invoke.parseArgs(SeekArgs::class.java)
        withService(invoke) {
            it.player.seekTo((args.positionSeconds * 1000.0).toLong())
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun setVolume(invoke: Invoke) {
        val args = invoke.parseArgs(VolumeArgs::class.java)
        withService(invoke) {
            it.setVolume(args.volume.toFloat())
            invoke.resolve(snapshot(it))
        }
    }

    @Command
    fun clear(invoke: Invoke) = withService(invoke) {
        it.player.stop()
        it.player.clearMediaItems()
        it.clearGrant()
        invoke.resolve(snapshot(it))
    }

    private companion object {
        /** Counts the snapshots, for as long as the app's process may tell them to a page. */
        var sequence = 0L
    }
}
