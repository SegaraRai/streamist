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

/** Media3 marks the intent of a notification that was swiped away with it. */
private const val NOTIFICATION_DISMISSED = "androidx.media3.session.NOTIFICATION_DISMISSED_EVENT_KEY"

@OptIn(UnstableApi::class)
class PlaybackService : MediaSessionService() {
    /** The account that the loaded track plays for. */
    private var account: String? = null
    private var session: MediaSession? = null
    /** The player itself. The session has it behind the system's controls. */
    lateinit var player: Player
        private set
    private lateinit var controls: SystemControlsPlayer

    /** Whether nothing is loaded because the app was closed, and not because playback is over. */
    private var ended = false
    private val files by lazy { HeldMediaFiles(applicationContext) }
    private val handler = Handler(Looper.getMainLooper())
    private val saved by lazy { SavedPlayback(this) }
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }

    /** Tells the host when it can reach its server again, and whether data may be paid for. */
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
            // The strength of a signal is a change too.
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

    /** Whether it plays, or will once enough has arrived; not while a call holds it. */
    val playing: Boolean
        get() = player.playWhenReady &&
            player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            (player.playbackState == Player.STATE_READY ||
                player.playbackState == Player.STATE_BUFFERING)

    /** Without its notification, music could not be stopped. Another device just plays on. */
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

        /** A headset or the system asks for music and nothing is loaded. */
        override fun onPlaybackResumption(
            mediaSession: MediaSession,
            controller: MediaSession.ControllerInfo,
            isForPlayback: Boolean,
        ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> {
            if (PlaybackHost.attached && isForPlayback) {
                // It knows better what plays, on whichever device.
                PlaybackHost.request("play")
                return Futures.immediateFailedFuture(IllegalStateException("The host is asked"))
            }
            // The host goes on from here once it has started, or opened again what it had.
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
        controls = SystemControlsPlayer(exoPlayer) { PlaybackHost.seeked(this) }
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
        PlaybackHost.beginSoon(applicationContext)
        connectivity.registerDefaultNetworkCallback(networkCallback, handler)
        OutputDevices.onChanged = controls::deviceChanged
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = session

    /**
     * The host listens now, something else plays on another device than before, or the user hid
     * that or came back to it.
     */
    fun controlsChanged() {
        val remote = PlaybackHost.remote.takeUnless { PlaybackHost.hidden }
        controls.changed(remote)
        OutputDevices.show(applicationContext, remote)
        triggerNotificationUpdate()
    }

    fun setVolume(value: Float) {
        volume = value.coerceIn(0f, 1f)
        applyVolume()
    }

    private fun applyVolume() {
        player.volume = volume * (player.currentMediaItem?.gain ?: 1f).coerceIn(0f, 1f)
    }

    /** Loads what played last, if it is of the account that the app plays for. */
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

    /** Has a track follow the loaded one without a gap, or nothing. */
    fun setNext(item: MediaItem?) {
        if (player.currentMediaItem == null) {
            return
        }
        player.removeMediaItems(player.currentMediaItemIndex + 1, player.mediaItemCount)
        item?.let(player::addMediaItem)
    }

    /**
     * Takes new metadata or gain for the loaded or the reserved track, such as artwork changed
     * while it plays. The item keeps its source, so the player goes on without loading it again.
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
        // After a failure it tries again where it stood.
        if (player.playerError != null) player.prepare()
        player.play()
    }

    /** Stops, takes the notification away, and keeps what played last for a headset to resume. */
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
        // What was resumed without the app stays with its account.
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
        // Nothing sounds here, so nothing of the app stays. The system may end the process before
        // the service, which would leave the notification behind.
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
