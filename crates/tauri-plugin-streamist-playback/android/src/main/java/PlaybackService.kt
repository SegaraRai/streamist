package app.streamist.playback

import android.os.Bundle
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import android.os.Handler
import android.os.Looper

private const val GAIN = "app.streamist.playback.gain"

/** Carries a track's gain with its metadata, to where the volume is applied. */
internal fun gainExtras(gain: Float) = Bundle().apply { putFloat(GAIN, gain) }

internal val MediaItem.gain: Float
    get() = mediaMetadata.extras?.getFloat(GAIN, 1f) ?: 1f

@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    /** The account that the loaded track plays for. */
    private var account: String? = null
    private var session: MediaSession? = null
    /** The player itself. The session has it behind the system's controls. */
    lateinit var player: Player
        private set
    private lateinit var controls: SystemControlsPlayer
    private val files by lazy { HeldMediaFiles(applicationContext) }
    private val handler = Handler(Looper.getMainLooper())
    private val saved by lazy { SavedPlayback(this) }
    private val persistPlayback = object : Runnable {
        override fun run() {
            savePlayback()
            handler.postDelayed(this, 5_000L)
        }
    }
    /** The listener's volume; the player's own also counts the gain of what plays. */
    var volume = 1f
        private set
    private val playerListener = object : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            applyVolume()
            // What has played is not kept, so that Previous restarts the track, as it does after
            // a load.
            if (player.currentMediaItemIndex > 0) {
                player.removeMediaItems(0, player.currentMediaItemIndex)
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w("Streamist", "A track cannot play", error)
            controls.page?.failed()
        }

        override fun onTimelineChanged(timeline: Timeline, reason: Int) {
            val addresses = (0 until player.mediaItemCount).mapNotNull {
                player.getMediaItemAt(it).localConfiguration?.uri
            }
            files.hold(addresses.filterTo(HashSet()) { it.isMediaFile })
        }

        override fun onMediaMetadataChanged(mediaMetadata: MediaMetadata) = applyVolume()

        override fun onEvents(player: Player, events: Player.Events) {
            if (events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) && player.currentMediaItem == null) {
                saved.clear()
            } else {
                savePlayback()
            }
            if (events.containsAny(
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                )
            ) {
                controls.page?.changed()
            }
        }
    }

    /** Whether it plays, or will once enough has arrived; not while a call holds it. */
    val playing: Boolean
        get() = player.playWhenReady &&
            player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            (player.playbackState == Player.STATE_READY ||
                player.playbackState == Player.STATE_BUFFERING)

    private val sessionCallback = object : MediaSession.Callback {
        /** A headset or the system asks for music and nothing is loaded. */
        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            // An open page decides what plays.
            val item = if (controls.page == null) saved.item(account) else null
            if (item == null) {
                return Futures.immediateFailedFuture(IllegalStateException("Nothing to resume"))
            }
            setVolume(saved.volume)
            return Futures.immediateFuture(
                MediaSession.MediaItemsWithStartPosition(listOf(item), 0, saved.positionMs),
            )
        }
    }

    override fun onCreate() {
        super.onCreate()
        active = this
        // It reads the files of saved music by itself.
        val dataSourceFactory = DefaultDataSource.Factory(
            this,
            MediaFileDataSource.Factory(applicationContext),
        )
        val exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(
                androidx.media3.exoplayer.source.DefaultMediaSourceFactory(dataSourceFactory),
            )
            // Pauses for calls and other players, and when headphones are unplugged.
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            // Streams go on with the screen off.
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        player = exoPlayer
        controls = SystemControlsPlayer(exoPlayer)
        exoPlayer.addListener(playerListener)
        // The server refuses artwork without credentials, so it comes from the media store too.
        val artworkLoader = CacheBitmapLoader(
            DataSourceBitmapLoader.Builder(this)
                .setDataSourceFactory(dataSourceFactory)
                .build(),
        )
        session = MediaSession.Builder(this, controls)
            .setBitmapLoader(artworkLoader)
            .setCallback(sessionCallback)
            .build()
        handler.postDelayed(persistPlayback, 5_000L)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /** Has the system's controls reach the page, and ask it alone while another device plays. */
    fun attach(page: ControlledPage, forward: Boolean) = controls.attach(page, forward)

    /** The page is gone: the system's controls act on the player alone. */
    fun detach(page: ControlledPage) = controls.detach(page)

    fun setVolume(value: Float) {
        volume = value.coerceIn(0f, 1f)
        applyVolume()
    }

    private fun applyVolume() {
        player.volume = volume * (player.currentMediaItem?.gain ?: 1f).coerceIn(0f, 1f)
    }

    /** Loads what played last, if it is of the account that the app plays for. */
    fun restoreSavedPlayback(account: String?) {
        if (account == null || player.currentMediaItem != null) return
        val item = saved.item(account) ?: return
        this.account = account
        player.setMediaItem(item, saved.positionMs)
        player.prepare()
    }

    fun load(item: MediaItem, positionMs: Long, account: String) {
        this.account = account
        player.setMediaItem(item, positionMs)
        player.prepare()
    }

    fun play() {
        // After a failure it tries again where it stood.
        if (player.playerError != null) player.prepare()
        player.play()
    }

    fun clear() {
        player.stop()
        player.clearMediaItems()
        account = null
        saved.clear()
    }

    companion object {
        @Volatile
        private var active: PlaybackService? = null

        fun current(): PlaybackService? = active
    }

    private fun savePlayback() {
        // What was resumed without the app stays with its account.
        val account = account ?: saved.account ?: return
        saved.save(player, account, volume)
    }

    override fun onTaskRemoved(rootIntent: android.content.Intent?) {
        savePlayback()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        handler.removeCallbacks(persistPlayback)
        savePlayback()
        player.removeListener(playerListener)
        player.release()
        files.release()
        session?.release()
        session = null
        active = null
        super.onDestroy()
    }
}
