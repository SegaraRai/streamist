package app.streamist.playback

import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import okhttp3.OkHttpClient
import java.io.IOException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.CacheBitmapLoader
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import android.os.Handler
import android.os.Looper
import java.util.concurrent.atomic.AtomicReference

private data class Grant(val token: String, val origin: String, val account: String)

private const val GAIN = "app.streamist.playback.gain"

/** Carries a track's gain with its metadata, to where the volume is applied. */
internal fun gainExtras(gain: Float) = Bundle().apply { putFloat(GAIN, gain) }

internal val MediaItem.gain: Float
    get() = mediaMetadata.extras?.getFloat(GAIN, 1f) ?: 1f

private class AuthenticatedHttpDataSourceFactory(
    private val grant: AtomicReference<Grant?>,
) : DataSource.Factory {
    private val http = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .addInterceptor { chain ->
            val request = chain.request()
            val auth = grant.get() ?: throw IOException("No playback account")
            val url = request.url
            if (!url.toString().startsWith(auth.origin + "/media/")) {
                throw IOException("Unexpected media origin")
            }
            chain.proceed(request.newBuilder()
                .header("Authorization", "Bearer "+auth.token)
                .header("Sec-Streamist-Native", "1")
                .build())
        }.build()

    override fun createDataSource(): DataSource = OkHttpDataSource.Factory(http).createDataSource()
}

@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    private val grant = AtomicReference<Grant?>(null)
    private var session: MediaSession? = null
    /** The player itself. The session has it behind the system's controls. */
    lateinit var player: Player
        private set
    private lateinit var controls: SystemControlsPlayer
    /** Whether the current track failed: another try is not playing until it sounds. */
    private var recovering = false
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
            recovering = false
            applyVolume()
            // What has played is not kept, so that Previous restarts the track, as it does after
            // a load.
            if (player.currentMediaItemIndex > 0) {
                player.removeMediaItems(0, player.currentMediaItemIndex)
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            recovering = true
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            if (playbackState == Player.STATE_READY) recovering = false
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
            when (player.playbackState) {
                Player.STATE_READY -> true
                Player.STATE_BUFFERING -> !recovering
                else -> false
            }

    private val sessionCallback = object : MediaSession.Callback {
        /** A headset or the system asks for music and nothing is loaded. */
        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            // An open page decides what plays.
            val item = if (controls.page == null) saved.item(grant.get()?.account) else null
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
        val httpDataSourceFactory = AuthenticatedHttpDataSourceFactory(grant)
        val dataSourceFactory = DefaultDataSource.Factory(this, httpDataSourceFactory)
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
        // Notification artwork is fetched outside the WebView. It must reuse the authenticated
        // factory used for audio; the default MediaSession loader caused 401s and blank artwork.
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

    fun restoreSavedPlayback() {
        if (player.currentMediaItem != null) return
        val item = saved.item(grant.get()?.account ?: return) ?: return
        player.setMediaItem(item, saved.positionMs)
        player.prepare()
    }

    fun clearGrant() {
        grant.set(null)
        saved.clear()
    }

    fun setAccessToken(token: String, origin: String, account: String) {
        if (grant.get()?.account != account && saved.account != account) {
            player.clearMediaItems()
            saved.clear()
        }
        grant.set(Grant(token, origin, account))
        if (player.playerError != null && player.currentMediaItem != null) {
            // Goes on where it failed, and keeps the reserved track.
            player.prepare()
        }
    }

    companion object {
        @Volatile
        private var active: PlaybackService? = null

        fun current(): PlaybackService? = active
    }

    private fun savePlayback() {
        // What was resumed without the app stays with its account.
        val account = grant.get()?.account ?: saved.account ?: return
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
        session?.release()
        session = null
        active = null
        super.onDestroy()
    }
}
