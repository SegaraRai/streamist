package app.streamist.playback

import android.net.Uri
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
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

private val MediaItem.gain: Float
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
    private val preferences by lazy { getSharedPreferences("streamist-playback", MODE_PRIVATE) }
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
                preferences.edit().clear().apply()
            } else {
                savePlayback()
            }
            if (events.containsAny(
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                )
            ) {
                controls.page?.changed()
            }
        }
    }

    /** Whether it plays, or will once enough has arrived. */
    val playing: Boolean
        get() = player.playWhenReady && when (player.playbackState) {
            Player.STATE_READY -> true
            Player.STATE_BUFFERING -> !recovering
            else -> false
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
        val source = preferences.getString("source", null) ?: return
        if (!isRestorableSource(source)) {
            preferences.edit().clear().apply()
            return
        }
        val auth = grant.get() ?: return
        if (preferences.getString("account", null) != auth.account) return
        val metadata = MediaMetadata.Builder()
            .setTitle(preferences.getString("title", ""))
            .setArtist(preferences.getString("artist", ""))
            .setAlbumTitle(preferences.getString("album", ""))
            .setExtras(gainExtras(preferences.getFloat("gain", 1f)))
            .apply {
                preferences.getString("artwork", null)?.let { setArtworkUri(Uri.parse(it)) }
            }
            .build()
        val item = MediaItem.Builder()
            .setUri(source)
            .setMediaId(source)
            .setMediaMetadata(metadata)
            .build()
        player.setMediaItem(item, preferences.getLong("position", 0L))
        player.prepare()
    }

    fun clearGrant() {
        grant.set(null)
        preferences.edit().clear().apply()
    }

    fun setAccessToken(token: String, origin: String, account: String) {
        if (grant.get()?.account != account && preferences.getString("account", null) != account) {
            player.clearMediaItems()
            preferences.edit().clear().apply()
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
        val item = player.currentMediaItem
        val source = item?.localConfiguration?.uri?.toString()
        if (item == null || source == null) return
        val metadata = item.mediaMetadata
        val account = grant.get()?.account ?: return
        preferences.edit()
            .putString("account", account)
            .putString("source", source)
            .putString("title", metadata.title?.toString().orEmpty())
            .putString("artist", metadata.artist?.toString().orEmpty())
            .putString("album", metadata.albumTitle?.toString().orEmpty())
            .putString("artwork", metadata.artworkUri?.toString())
            .putFloat("gain", item.gain)
            .putLong("position", player.currentPosition.coerceAtLeast(0L))
            .apply()
    }

    private fun isRestorableSource(source: String): Boolean {
        if (source.startsWith("file:")) {
            return true
        }
        val uri = Uri.parse(source)
        return uri.scheme == "https" && uri.path?.startsWith("/media/") == true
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
