package app.streamist.playback

import android.content.Context
import android.media.MediaRoute2Info
import android.media.MediaRoute2ProviderService
import android.media.MediaRouter2
import android.media.RouteDiscoveryPreference
import android.media.RoutingSessionInfo
import android.os.Bundle
import android.os.Handler
import android.os.Looper

/**
 * The device that plays in place of this one, as the system knows outputs of music: that is where
 * the media controls take the name from that they show beside the track. The app offers the device
 * as an output with [OutputDeviceService] and chooses it itself. The system only listens while the
 * app is in front, so there may be a track without it. For the main thread.
 */
internal object OutputDevice {
    private const val ROUTE = "device"
    private const val FEATURE = "app.streamist.playback.DEVICE"

    /** Finds the device. The system starts the service only for an app that actively looks. */
    private val finding = RouteDiscoveryPreference.Builder(listOf(FEATURE), true).build()

    /** Has the system list the outputs of this device beside it, to bring playback here. */
    private val offering = RouteDiscoveryPreference.Builder(
        listOf(FEATURE, MediaRoute2Info.FEATURE_LIVE_AUDIO),
        false,
    ).build()

    private val main = Handler(Looper.getMainLooper())
    private var router: MediaRouter2? = null
    private var service: OutputDeviceService? = null
    private var shown: RemoteTrack? = null
    private var sought: RouteDiscoveryPreference? = null

    /** Names each use of the device, as the system may end one after the next has begun. */
    private var uses = 0
    private val use get() = "playback-$uses"

    /** Hears of a new [session]. */
    var onChanged: () -> Unit = {}

    /** What the system calls the use of the device, for the player to name; null while unknown. */
    var session: String? = null
        private set(value) {
            if (field != value) {
                field = value
                onChanged()
            }
        }

    /** Chooses the device once it is found; the system keeps the service while it is in use. */
    private val search = object : MediaRouter2.RouteCallback() {
        override fun onRoutesUpdated(routes: List<MediaRoute2Info>) {
            if (shown == null || session != null) {
                return
            }
            routes.find { FEATURE in it.features }?.let { router?.transferTo(it) }
        }
    }

    private val transfers = object : MediaRouter2.TransferCallback() {
        override fun onTransfer(
            oldController: MediaRouter2.RoutingController,
            newController: MediaRouter2.RoutingController,
        ) {
            if (newController.selectedRoutes.none { FEATURE in it.features }) {
                left()
            } else if (shown != null) {
                session = newController.id
                look()
            }
        }
    }

    fun show(context: Context, remote: RemoteTrack?) {
        shown = remote
        if (router == null) {
            router = MediaRouter2.getInstance(context).also {
                it.registerTransferCallback(main::post, transfers)
            }
        }
        if (remote == null) {
            end()
        } else {
            service?.update(route(remote), session(remote))
        }
        look()
    }

    fun started(service: OutputDeviceService) {
        this.service = service
        shown?.let { service.update(route(it), session(it)) }
    }

    fun stopped(service: OutputDeviceService) {
        if (this.service === service) {
            this.service = null
            session = null
            look()
        }
    }

    /** What the system is to know of the device now that it is chosen, or null if it is gone. */
    fun chosen(): RoutingSessionInfo? {
        uses++
        return shown?.let(::session)
    }

    /** The system ended a use of the device. */
    fun released(use: String) {
        if (use == this.use) {
            left()
        }
    }

    /** The user chose this device in place of the one that plays. */
    private fun left() {
        if (session == null) {
            return
        }
        end()
        PlaybackHost.request("transfer")
    }

    private fun end() {
        service?.end()
        session = null
    }

    private fun look() {
        val router = router ?: return
        val seek = when {
            shown == null -> null
            session == null -> finding
            else -> offering
        }
        if (seek == sought) {
            return
        }
        sought = seek
        if (seek == null) {
            router.unregisterRouteCallback(search)
        } else {
            // In place of what it looked for before.
            router.registerRouteCallback(main::post, search, seek)
        }
    }

    private fun route(remote: RemoteTrack): MediaRoute2Info =
        MediaRoute2Info.Builder(ROUTE, remote.device)
            .addFeature(FEATURE)
            .setType(
                if (remote.kind == "android") {
                    MediaRoute2Info.TYPE_REMOTE_SMARTPHONE
                } else {
                    MediaRoute2Info.TYPE_REMOTE_COMPUTER
                },
            )
            .setConnectionState(MediaRoute2Info.CONNECTION_STATE_CONNECTED)
            .setVolumeHandling(volumeHandling(remote))
            .setVolumeMax(RemoteTrack.STEPS)
            .setVolume(remote.volume ?: 0)
            .build()

    private fun session(remote: RemoteTrack): RoutingSessionInfo =
        RoutingSessionInfo.Builder(use, checkNotNull(service).packageName)
            .setName(remote.device)
            .addSelectedRoute(ROUTE)
            .setVolumeHandling(volumeHandling(remote))
            .setVolumeMax(RemoteTrack.STEPS)
            .setVolume(remote.volume ?: 0)
            .build()

    private fun volumeHandling(remote: RemoteTrack) =
        if (remote.volume == null) {
            MediaRoute2Info.PLAYBACK_VOLUME_FIXED
        } else {
            MediaRoute2Info.PLAYBACK_VOLUME_VARIABLE
        }
}

/** Tells the system of [OutputDevice], and hears what the user does with it. */
class OutputDeviceService : MediaRoute2ProviderService() {
    override fun onCreate() {
        super.onCreate()
        OutputDevice.started(this)
    }

    override fun onDestroy() {
        OutputDevice.stopped(this)
        super.onDestroy()
    }

    internal fun update(route: MediaRoute2Info, session: RoutingSessionInfo) {
        notifyRoutes(listOf(route))
        if (getSessionInfo(session.id) != null) {
            notifySessionUpdated(session)
        }
    }

    internal fun end() {
        allSessionInfo.forEach { notifySessionReleased(it.id) }
        notifyRoutes(emptyList())
    }

    override fun onCreateSession(
        requestId: Long,
        packageName: String,
        routeId: String,
        sessionHints: Bundle?,
    ) {
        val session = OutputDevice.chosen().takeIf { packageName == this.packageName }
        if (session == null) {
            notifyRequestFailed(requestId, REASON_REJECTED)
        } else {
            notifySessionCreated(requestId, session)
        }
    }

    override fun onReleaseSession(requestId: Long, sessionId: String) {
        OutputDevice.released(sessionId)
        if (getSessionInfo(sessionId) != null) {
            notifySessionReleased(sessionId)
        }
    }

    override fun onSetRouteVolume(requestId: Long, routeId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    override fun onSetSessionVolume(requestId: Long, sessionId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    // There is one device, so there is nothing to add, to leave out or to change to.
    override fun onSelectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)

    override fun onDeselectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)

    override fun onTransferToRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)
}
