package app.streamist.playback

import androidx.annotation.OptIn
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * Player adapter exposed to OS media controls (notifications, lock screen, headsets, and
 * wearables). Commands act on the local ExoPlayer immediately so controls work offline and before
 * the Rust host starts, while delegating queue navigation (previous, unqueued next) and remote
 * device control to the host.
 */
@OptIn(UnstableApi::class)
internal class SystemControlsPlayer(
    private val local: Player,
    private val onSeeked: () -> Unit,
) : ForwardingSimpleBasePlayer(local) {
    private val forward get() = PlaybackHost.forward

    /** Remote track state shown in system media controls instead of the local player. */
    private var remote: RemoteTrack? = null

    fun changed(remote: RemoteTrack?) {
        this.remote = remote
        if (forward) {
            // Also applies while paused during a phone call, which appears as paused to the host.
            local.pause()
        }
        invalidateState()
    }

    /** Invalidates Media3 state when the MediaRouter2 remote routing session changes. */
    fun deviceChanged() {
        if (remote != null) {
            invalidateState()
        }
    }

    override fun getState(): State {
        remote?.let { return it.state(OutputDevices.session) }
        val state = super.getState()
        if (!PlaybackHost.attached || local.currentMediaItem == null) {
            return state
        }
        return state.buildUpon()
            .setAvailableCommands(
                state.availableCommands.buildUpon()
                    .addAll(Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_PREVIOUS)
                    .build(),
            )
            .build()
    }

    override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> =
        if (forward) {
            ask(if (playWhenReady) "play" else "pause")
        } else {
            super.handleSetPlayWhenReady(playWhenReady)
        }

    /** Suppress local re-preparation when commands are being forwarded to a remote device. */
    override fun handlePrepare(): ListenableFuture<*> =
        if (forward) Futures.immediateVoidFuture() else super.handlePrepare()

    override fun handleSeek(
        mediaItemIndex: Int,
        positionMs: Long,
        seekCommand: Int,
    ): ListenableFuture<*> {
        if (!PlaybackHost.attached) {
            return super.handleSeek(mediaItemIndex, positionMs, seekCommand)
        }
        return when (seekCommand) {
            Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM ->
                if (!forward && reservesAnother()) {
                    super.handleSeek(mediaItemIndex, positionMs, seekCommand)
                } else {
                    ask("next")
                }
            Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM ->
                ask("previous")
            else -> if (forward) {
                // Ignore seeks when no remote track is displayed, as controls would reflect a stale item.
                if (remote != null) {
                    PlaybackHost.seekTo(positionMs)
                }
                Futures.immediateVoidFuture()
            } else {
                super.handleSeek(mediaItemIndex, positionMs, seekCommand).also { onSeeked() }
            }
        }
    }

    override fun handleSetDeviceVolume(deviceVolume: Int, flags: Int): ListenableFuture<*> {
        val remote = remote ?: return super.handleSetDeviceVolume(deviceVolume, flags)
        remote.volume = deviceVolume
        PlaybackHost.setVolume(RemoteTrack.fraction(deviceVolume))
        return Futures.immediateVoidFuture()
    }

    override fun handleIncreaseDeviceVolume(flags: Int): ListenableFuture<*> =
        remote?.volume?.let { handleSetDeviceVolume(it + 1, flags) }
            ?: super.handleIncreaseDeviceVolume(flags)

    override fun handleDecreaseDeviceVolume(flags: Int): ListenableFuture<*> =
        remote?.volume?.let { handleSetDeviceVolume((it - 1).coerceAtLeast(0), flags) }
            ?: super.handleDecreaseDeviceVolume(flags)

    /** True when the queued next item has a different URI (excludes repeat-one of the same track). */
    private fun reservesAnother(): Boolean {
        val next = local.nextMediaItemIndex.takeIf { local.hasNextMediaItem() } ?: return false
        return local.getMediaItemAt(next).localConfiguration?.uri !=
            local.currentMediaItem?.localConfiguration?.uri
    }

    private fun ask(request: String): ListenableFuture<*> {
        PlaybackHost.request(request)
        return Futures.immediateVoidFuture()
    }
}
