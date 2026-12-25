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
import org.json.JSONObject

/** Another device of the account. Its volume counts in the steps of the volume keys. */
internal class Output(val id: String, val name: String, val kind: String, val volume: Int?) {
    constructor(json: JSONObject) : this(
        json.getString("id"),
        json.getString("name"),
        json.getString("kind"),
        if (json.isNull("volume")) null else RemoteTrack.steps(json.getDouble("volume")),
    )
}

/**
 * The account's other devices, as the system knows outputs of music. It lists them where the media
 * controls name the output, which is how the user sends the music to one and brings it back, and
 * where the controls take the name from of the device that plays in place of this one. The app
 * offers them with [OutputDeviceService], and chooses the one that plays itself. The system only
 * listens to that while the app is in front, so there may be a track without it. For the main
 * thread.
 */
internal object OutputDevices {
    private const val FEATURE = "app.streamist.playback.DEVICE"

    /** How long a device may take to play what it was sent. */
    private const val PATIENCE_MS = 10_000L

    /** Finds the devices. The system starts the service only for an app that actively looks. */
    private val finding = RouteDiscoveryPreference.Builder(listOf(FEATURE), true).build()

    /**
     * Has the system list them beside the outputs of this device. It starts the service itself
     * when the user opens the list.
     */
    private val offering = RouteDiscoveryPreference.Builder(
        listOf(FEATURE, MediaRoute2Info.FEATURE_LIVE_AUDIO),
        false,
    ).build()

    /** What the user asked of the system, which waits until the device plays. */
    private class Request(val id: Long, val device: String, val creates: Boolean)

    private val main = Handler(Looper.getMainLooper())
    private var router: MediaRouter2? = null
    private var service: OutputDeviceService? = null
    private var outputs = emptyList<Output>()
    private var shown: RemoteTrack? = null
    private var sought: RouteDiscoveryPreference? = null
    private var request: Request? = null

    /** Whether the system is about to give a [session]. */
    private var choosing = false

    /** Names each use of a device, as the system may end one after the next has begun. */
    private var uses = 0
    private val use get() = "playback-$uses"

    /** Hears of a new [session]. */
    var onChanged: () -> Unit = {}

    /** What the system calls the use of the device that plays; null while it knows of none. */
    var session: String? = null
        private set(value) {
            if (field != value) {
                field = value
                onChanged()
            }
        }

    private val search = object : MediaRouter2.RouteCallback() {
        override fun onRoutesUpdated(routes: List<MediaRoute2Info>) = choose(routes)
    }

    private val transfers = object : MediaRouter2.TransferCallback() {
        override fun onTransfer(
            oldController: MediaRouter2.RoutingController,
            newController: MediaRouter2.RoutingController,
        ) {
            choosing = false
            if (newController.selectedRoutes.none { FEATURE in it.features }) {
                left("transfer")
            } else if (shown != null) {
                session = newController.id
            }
            look()
        }

        override fun onTransferFailure(requestedRoute: MediaRoute2Info) {
            choosing = false
        }
    }

    /** Takes the devices that the user may send the music to. */
    fun offer(context: Context, devices: List<Output>) {
        outputs = devices
        update(context)
    }

    /** Takes what one of them plays. */
    fun show(context: Context, remote: RemoteTrack?) {
        shown = remote
        update(context)
    }

    private fun update(context: Context) {
        if (router == null) {
            router = MediaRouter2.getInstance(context).also {
                it.registerTransferCallback(main::post, transfers)
            }
        }
        service?.notifyRoutes(devices().map(::route))
        val remote = shown
        if (remote == null) {
            service?.end()
            session = null
        } else {
            answer(remote)
        }
        look()
    }

    fun started(service: OutputDeviceService) {
        this.service = service
        service.notifyRoutes(devices().map(::route))
    }

    fun stopped(service: OutputDeviceService) {
        if (this.service === service) {
            this.service = null
            request = null
            choosing = false
            session = null
            look()
        }
    }

    /** The user, or this app, chose a device. `creates` tells whether none was in use before. */
    fun chosen(id: Long, device: String, creates: Boolean) {
        refuse()
        val asked = Request(id, device, creates)
        request = asked
        val remote = shown
        if (remote?.id == device) {
            answer(remote)
            return
        }
        PlaybackHost.transferTo(device)
        main.postDelayed({ if (request === asked) refuse() }, PATIENCE_MS)
    }

    /** Tells the system which device plays, which may be what it waits for. */
    private fun answer(remote: RemoteTrack) {
        val service = service ?: return
        val asked = request?.takeIf { it.device == remote.id }
        if (asked != null) {
            request = null
        }
        if (asked?.creates == true) {
            uses++
            choosing = true
            service.notifySessionCreated(asked.id, session(service, remote))
        } else if (service.getSessionInfo(use) != null) {
            service.notifySessionUpdated(session(service, remote))
        }
    }

    private fun refuse() {
        request?.let {
            service?.notifyRequestFailed(
                it.id,
                MediaRoute2ProviderService.REASON_ROUTE_NOT_AVAILABLE,
            )
        }
        request = null
    }

    /** The user stopped using a device, rather than choosing another output. */
    fun released(use: String) {
        if (use == this.use) {
            left("stop")
        }
    }

    /** Playback leaves the device that plays for this one, as the request to the host says. */
    private fun left(request: String) {
        if (session == null) {
            return
        }
        service?.end()
        session = null
        PlaybackHost.request(request)
    }

    private fun look() {
        val router = router ?: return
        val seek = when {
            shown != null && session == null && !choosing -> finding
            shown != null || outputs.isNotEmpty() -> offering
            else -> null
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
            choose(router.routes)
        }
    }

    /** Has the system use the device that plays, once it knows it. */
    private fun choose(routes: List<MediaRoute2Info>) {
        val remote = shown
        if (remote == null || session != null || choosing) {
            return
        }
        // The system puts the name of the service before the one given here.
        routes.find { FEATURE in it.features && it.id.endsWith(":${remote.id}") }?.let {
            choosing = true
            router?.transferTo(it)
        }
    }

    /** All that are offered, and the one that plays, which may offer nothing by itself. */
    private fun devices(): List<Output> {
        val remote = shown ?: return outputs
        return outputs.filter { it.id != remote.id } + remote.output
    }

    private fun route(device: Output): MediaRoute2Info =
        MediaRoute2Info.Builder(device.id, device.name)
            .addFeature(FEATURE)
            .setType(
                if (device.kind == "android") {
                    MediaRoute2Info.TYPE_REMOTE_SMARTPHONE
                } else {
                    MediaRoute2Info.TYPE_REMOTE_COMPUTER
                },
            )
            .setVolumeHandling(volumeHandling(device.volume))
            .setVolumeMax(RemoteTrack.STEPS)
            .setVolume(device.volume ?: 0)
            .build()

    private fun session(context: Context, remote: RemoteTrack): RoutingSessionInfo {
        val session = RoutingSessionInfo.Builder(use, context.packageName)
            .setName(remote.device)
            .addSelectedRoute(remote.id)
            .setVolumeHandling(volumeHandling(remote.volume))
            .setVolumeMax(RemoteTrack.STEPS)
            .setVolume(remote.volume ?: 0)
        outputs.filter { it.id != remote.id }.forEach { session.addTransferableRoute(it.id) }
        return session.build()
    }

    private fun volumeHandling(volume: Int?) =
        if (volume == null) {
            MediaRoute2Info.PLAYBACK_VOLUME_FIXED
        } else {
            MediaRoute2Info.PLAYBACK_VOLUME_VARIABLE
        }
}

/** Tells the system of [OutputDevices], and hears what the user does with them. */
class OutputDeviceService : MediaRoute2ProviderService() {
    override fun onCreate() {
        super.onCreate()
        OutputDevices.started(this)
    }

    override fun onDestroy() {
        OutputDevices.stopped(this)
        super.onDestroy()
    }

    internal fun end() = allSessionInfo.forEach { notifySessionReleased(it.id) }

    override fun onCreateSession(
        requestId: Long,
        packageName: String,
        routeId: String,
        sessionHints: Bundle?,
    ) {
        if (packageName == this.packageName) {
            OutputDevices.chosen(requestId, routeId, creates = true)
        } else {
            notifyRequestFailed(requestId, REASON_REJECTED)
        }
    }

    override fun onTransferToRoute(requestId: Long, sessionId: String, routeId: String) =
        OutputDevices.chosen(requestId, routeId, creates = false)

    override fun onReleaseSession(requestId: Long, sessionId: String) {
        OutputDevices.released(sessionId)
        if (getSessionInfo(sessionId) != null) {
            notifySessionReleased(sessionId)
        }
    }

    // Only the device that plays has a volume to change here.
    override fun onSetRouteVolume(requestId: Long, routeId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    override fun onSetSessionVolume(requestId: Long, sessionId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    // One device plays at a time.
    override fun onSelectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)

    override fun onDeselectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)
}
