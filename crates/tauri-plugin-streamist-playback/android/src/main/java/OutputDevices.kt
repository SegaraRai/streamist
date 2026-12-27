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

/** Another playback device on the same account, with volume quantized to hardware volume steps. */
internal class Output(val id: String, val name: String, val kind: String, val volume: Int?) {
    constructor(json: JSONObject) : this(
        json.getString("id"),
        json.getString("name"),
        json.getString("kind"),
        if (json.isNull("volume")) null else RemoteTrack.steps(json.getDouble("volume")),
    )
}

/**
 * Exposes other devices on the account as Android MediaRouter2 output routes. This lets the user
 * transfer playback via the system output switcher and displays the active remote device name in
 * media controls. Routes are published through [OutputDeviceService] and selected automatically;
 * Android only honors route selection while the app is in the foreground, so a remote track may
 * play without an active routing session. Main thread only.
 */
internal object OutputDevices {
    private const val FEATURE = "app.streamist.playback.DEVICE"

    /** Timeout waiting for a target device to start playing after a transfer request. */
    private const val PATIENCE_MS = 10_000L

    /** Active discovery preference; Android binds the provider service only during active scans. */
    private val finding = RouteDiscoveryPreference.Builder(listOf(FEATURE), true).build()

    /**
     * Passive discovery preference that lists remote devices alongside local outputs; Android
     * binds the provider service when the user opens the output switcher.
     */
    private val offering = RouteDiscoveryPreference.Builder(
        listOf(FEATURE, MediaRoute2Info.FEATURE_LIVE_AUDIO),
        false,
    ).build()

    /** Pending route transfer request awaiting confirmation that the target device is playing. */
    private class Request(val id: Long, val device: String, val creates: Boolean)

    private val main = Handler(Looper.getMainLooper())
    private var router: MediaRouter2? = null
    private var service: OutputDeviceService? = null
    private var outputs = emptyList<Output>()
    private var shown: RemoteTrack? = null
    private var sought: RouteDiscoveryPreference? = null
    private var request: Request? = null

    /** Whether a MediaRouter2 transfer is currently in progress. */
    private var choosing = false

    /** Monotonic counter for routing session IDs, since release callbacks can overlap a new session. */
    private var uses = 0
    private val use get() = "playback-$uses"

    /** Invoked when [session] changes. */
    var onChanged: () -> Unit = {}

    /** Active MediaRouter2 routing session ID for the playing remote device, or null if none. */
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

    /** Updates the list of remote devices available as playback transfer targets. */
    fun offer(context: Context, devices: List<Output>) {
        outputs = devices
        update(context)
    }

    /** Updates the currently playing remote track (or null when playback is local or stopped). */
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

    /** Handles route selection by the user or app; `creates` is true when starting a new session. */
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

    /** Notifies MediaRouter2 of the active remote device, completing any matching pending request. */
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

    /** Handles the user releasing the current remote session without selecting another route. */
    fun released(use: String) {
        if (use == this.use) {
            left("stop")
        }
    }

    /** Ends the remote routing session and sends `request` to the host to return playback locally. */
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
            // Replaces the previously registered route callback preference.
            router.registerRouteCallback(main::post, search, seek)
            choose(router.routes)
        }
    }

    /** Transfers MediaRouter2 to the route matching the currently playing remote device. */
    private fun choose(routes: List<MediaRoute2Info>) {
        val remote = shown
        if (remote == null || session != null || choosing) {
            return
        }
        // MediaRouter2 prefixes route IDs with the provider service name.
        routes.find { FEATURE in it.features && it.id.endsWith(":${remote.id}") }?.let {
            choosing = true
            router?.transferTo(it)
        }
    }

    /** Combined list of advertised output devices plus the active remote device if not listed. */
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

/** MediaRoute2ProviderService exposing [OutputDevices] routes and handling system route actions. */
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

    // Only the currently playing remote device has a controllable volume.
    override fun onSetRouteVolume(requestId: Long, routeId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    override fun onSetSessionVolume(requestId: Long, sessionId: String, volume: Int) =
        PlaybackHost.setVolume(RemoteTrack.fraction(volume))

    // Multi-device group playback is not supported; only one device plays at a time.
    override fun onSelectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)

    override fun onDeselectRoute(requestId: Long, sessionId: String, routeId: String) =
        notifyRequestFailed(requestId, REASON_REJECTED)
}
