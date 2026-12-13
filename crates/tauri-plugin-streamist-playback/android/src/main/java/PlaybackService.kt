package app.streamist.playback

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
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
    private val handler = Handler(Looper.getMainLooper())
    private val preferences by lazy { getSharedPreferences("streamist-playback", MODE_PRIVATE) }
    private val persistPlayback = object : Runnable {
        override fun run() {
            savePlayback()
            handler.postDelayed(this, 5_000L)
        }
    }
    private val playerListener = object : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            if (events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) && player.currentMediaItem == null) {
                preferences.edit().clear().apply()
            } else {
                savePlayback()
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        active = this
        val httpDataSourceFactory = AuthenticatedHttpDataSourceFactory(grant)
        val dataSourceFactory = DefaultDataSource.Factory(this, httpDataSourceFactory)
        val player = ExoPlayer.Builder(this)
            .setMediaSourceFactory(
                androidx.media3.exoplayer.source.DefaultMediaSourceFactory(dataSourceFactory),
            )
            .build()
        player.addListener(playerListener)
        // Notification artwork is fetched outside the WebView. It must reuse the authenticated
        // factory used for audio; the default MediaSession loader caused 401s and blank artwork.
        val artworkLoader = CacheBitmapLoader(
            DataSourceBitmapLoader.Builder(this)
                .setDataSourceFactory(dataSourceFactory)
                .build(),
        )
        session = MediaSession.Builder(this, player)
            .setBitmapLoader(artworkLoader)
            .build()
        handler.postDelayed(persistPlayback, 5_000L)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    fun restoreSavedPlayback() {
        val player = session?.player ?: return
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
            session?.player?.clearMediaItems()
            preferences.edit().clear().apply()
        }
        grant.set(Grant(token, origin, account))
        val player = session?.player ?: return
        if (player.playerError != null && player.currentMediaItem != null) {
            val item = player.currentMediaItem ?: return
            val position = player.currentPosition
            player.setMediaItem(item, position)
            player.prepare()
        }
    }

    companion object {
        @Volatile
        private var active: PlaybackService? = null

        fun current(): PlaybackService? = active
    }

    private fun savePlayback() {
        val player = session?.player ?: return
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
            .putLong("position", player.currentPosition.coerceAtLeast(0L))
            .apply()
    }

    private fun isRestorableSource(source: String): Boolean {
        if (source.startsWith("http://127.0.0.1:")) return false
        if (source.startsWith("file:")) return true
        val uri = Uri.parse(source)
        return uri.scheme == "https" && uri.path?.startsWith("/media/") == true
    }

    override fun onTaskRemoved(rootIntent: android.content.Intent?) {
        savePlayback()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        handler.removeCallbacks(persistPlayback)
        session?.run {
            savePlayback()
            player.removeListener(playerListener)
            player.release()
            release()
        }
        session = null
        active = null
        super.onDestroy()
    }
}
