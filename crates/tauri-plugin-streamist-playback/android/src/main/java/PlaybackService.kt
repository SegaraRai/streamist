package app.streamist.playback

import android.app.NotificationManager
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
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
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import android.os.Handler
import android.os.Looper

/** Media3 intent extra set when the user swipes away the media notification. */
private const val NOTIFICATION_DISMISSED = "androidx.media3.session.NOTIFICATION_DISMISSED_EVENT_KEY"

@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    /** Account ID associated with the currently loaded track. */
    private var account: String? = null
    private var session: MediaSession? = null
    /** Underlying ExoPlayer instance, wrapped by [controls] for the MediaSession. */
    lateinit var player: Player
        private set
    private lateinit var controls: SystemControlsPlayer

    /** True when media items were cleared by [end] rather than natural playback completion. */
    private var ended = false
    private val files by lazy { HeldMediaFiles(applicationContext) }
    private val handler = Handler(Looper.getMainLooper())
    private val saved by lazy { SavedPlayback(this) }
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }

    /** Notifies the host of network availability and transport type changes. */
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        private var type: String? = null

        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) =
            tell(
                when {
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
                    else -> "other"
                },
            )

        override fun onLost(network: Network) = tell("none")

        private fun tell(type: String) {
            // Ignore capability updates that do not change the transport type (e.g., signal strength).
            if (type != this.type) {
                this.type = type
                PlaybackHost.network(online = type != "none", type)
            }
        }
    }
    private val persistPlayback = object : Runnable {
        override fun run() {
            savePlayback()
            handler.postDelayed(this, 5_000L)
        }
    }
    /** User-selected volume (0..1); ExoPlayer's actual volume multiplies this by track gain. */
    var volume = 1f
        private set
    private val playerListener = object : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            applyVolume()
            // Drop previously played items so Previous restarts the current track consistently.
            if (player.currentMediaItemIndex > 0) {
                player.removeMediaItems(0, player.currentMediaItemIndex)
            }
        }

        override fun onPlayerError(error: PlaybackException) {
            Log.w("Streamist", "A track cannot play", error)
            PlaybackHost.failed()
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
                if (!ended) {
                    saved.clear()
                }
            } else {
                ended = false
                savePlayback()
            }
            if (events.containsAny(
                    Player.EVENT_PLAY_WHEN_READY_CHANGED,
                    Player.EVENT_PLAYBACK_STATE_CHANGED,
                    Player.EVENT_PLAYBACK_SUPPRESSION_REASON_CHANGED,
                    Player.EVENT_MEDIA_ITEM_TRANSITION,
                )
            ) {
                PlaybackHost.changed(this@PlaybackService)
            }
        }
    }

    /** True when actively playing or buffering, excluding audio-focus suppression (e.g., phone calls). */
    val playing: Boolean
        get() = player.playWhenReady &&
            player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            (player.playbackState == Player.STATE_READY ||
                player.playbackState == Player.STATE_BUFFERING)

    /** Hides the notification and pauses local playback (remote devices keep playing). */
    private fun dismiss() {
        PlaybackHost.hidden = true
        if (!PlaybackHost.forward) {
            player.pause()
        }
        controlsChanged()
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) {
        if (PlaybackHost.hidden) {
            if (PlaybackHost.forward || !player.playWhenReady) {
                return
            }
            PlaybackHost.hidden = false
        }
        super.onUpdateNotification(session, startInForegroundRequired)
    }

    private val sessionCallback = object : MediaSession.Callback {
        override fun onMediaButtonEvent(
            session: MediaSession,
            controllerInfo: MediaSession.ControllerInfo,
            intent: Intent,
        ): Boolean {
            if (!intent.getBooleanExtra(NOTIFICATION_DISMISSED, false)) {
                return super.onMediaButtonEvent(session, controllerInfo, intent)
            }
            dismiss()
            return true
        }

        /** Handles media resumption requests from headsets or the OS when no item is loaded. */
        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            if (PlaybackHost.attached && isForPlayback) {
                // Delegate to the host, which owns queue state across all devices.
                PlaybackHost.request("play")
                return Futures.immediateFailedFuture(IllegalStateException("The host is asked"))
            }
            // Start the Rust host asynchronously so it can take over once initialized.
            PlaybackHost.beginSoon(applicationContext)
            val item = saved.item(account)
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
        setMediaNotificationProvider(PlaybackNotificationProvider(applicationContext))
        // Route media-store URIs through the Rust host's authenticated cache/downloader.
        val dataSourceFactory = DefaultDataSource.Factory(
            this,
            MediaFileDataSource.Factory(applicationContext),
        )
        val exoPlayer = ExoPlayer.Builder(this)
            .setMediaSourceFactory(
                androidx.media3.exoplayer.source.DefaultMediaSourceFactory(dataSourceFactory),
            )
            // Handle audio focus (calls/other apps) and pause when headphones disconnect.
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                    .build(),
                true,
            )
            .setHandleAudioBecomingNoisy(true)
            // Keep CPU and Wi-Fi awake while streaming with the screen off.
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build()
        player = exoPlayer
        controls = SystemControlsPlayer(exoPlayer) { PlaybackHost.seeked(this) }
        exoPlayer.addListener(playerListener)
        // Artwork endpoints require authentication, so load bitmaps through the same data source.
        val artworkLoader = CacheBitmapLoader(
            DataSourceBitmapLoader.Builder(this)
                .setDataSourceFactory(dataSourceFactory)
                .build(),
        )
        session = MediaSession.Builder(this, controls)
            .setBitmapLoader(artworkLoader)
            .setCallback(sessionCallback)
            .apply { PlayingPage.intent(this@PlaybackService)?.let(::setSessionActivity) }
            .build()
        handler.postDelayed(persistPlayback, 5_000L)
        PlaybackHost.beginSoon(applicationContext)
        connectivity.registerDefaultNetworkCallback(networkCallback, handler)
        OutputDevices.onChanged = controls::deviceChanged
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /**
     * Refreshes [controls], [OutputDevices], and the notification after host attach, remote track
     * updates, or notification visibility changes.
     */
    fun controlsChanged() {
        val remote = PlaybackHost.remote.takeUnless { PlaybackHost.hidden }
        controls.changed(remote)
        OutputDevices.show(applicationContext, remote)
        triggerNotificationUpdate()
    }

    /** Page of the track in the system's controls, which may play on another device. */
    val page: String?
        get() = controls.currentMediaItem.let { if (it == null) saved.page else it.page }

    fun setVolume(value: Float) {
        volume = value.coerceIn(0f, 1f)
        applyVolume()
    }

    private fun applyVolume() {
        player.volume = volume * (player.currentMediaItem?.gain ?: 1f).coerceIn(0f, 1f)
    }

    /** Restores the last saved track if it belongs to `account` and nothing is currently loaded. */
    fun restoreSavedPlayback(account: String?) {
        if (account == null || player.currentMediaItem != null) {
            return
        }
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

    /** Queues the next track for gapless playback, or clears any previously queued next track. */
    fun setNext(item: MediaItem?) {
        if (player.currentMediaItem == null) {
            return
        }
        player.removeMediaItems(player.currentMediaItemIndex + 1, player.mediaItemCount)
        item?.let(player::addMediaItem)
    }

    /**
     * Updates metadata and gain for a loaded or queued track (e.g., updated artwork) in place
     * without reloading its audio source.
     */
    internal fun updateMetadata(media: PlaybackMedia) {
        for (index in 0 until player.mediaItemCount) {
            val item = player.getMediaItemAt(index)
            if (item.mediaId == media.id) {
                player.replaceMediaItem(
                    index,
                    item.buildUpon().setMediaMetadata(media.metadata()).build(),
                )
            }
        }
    }

    fun play() {
        // Re-prepare after a playback error to retry from the current position.
        if (player.playerError != null) player.prepare()
        player.play()
    }

    /** Stops playback, removes the notification, and preserves saved state for headset resumption. */
    fun end() {
        savePlayback()
        ended = true
        player.stop()
        player.clearMediaItems()
        account = null
        pauseAllPlayersAndStopSelf()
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
        // Preserve the saved account ID when playback was resumed without the app UI.
        val account = account ?: saved.account ?: return
        saved.save(player, account, volume)
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        savePlayback()
        PlaybackHost.closed()
        if (!PlaybackHost.forward && player.playWhenReady) {
            super.onTaskRemoved(rootIntent)
            return
        }
        // Nothing is playing locally, so tear down the service and cancel the notification
        // explicitly in case Android kills the process before onDestroy runs.
        PlaybackHost.hidden = true
        controlsChanged()
        stopForeground(STOP_FOREGROUND_REMOVE)
        getSystemService(NotificationManager::class.java)
            .cancel(DefaultMediaNotificationProvider.DEFAULT_NOTIFICATION_ID)
        stopSelf()
    }

    override fun onDestroy() {
        OutputDevices.show(applicationContext, null)
        OutputDevices.onChanged = {}
        connectivity.unregisterNetworkCallback(networkCallback)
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
