package app.streamist.playback

import androidx.annotation.OptIn
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/**
 * The player as the system's controls have it: the notification, the lock screen, headsets and
 * watches. They act on this device's player at once, so that they work without a connection and
 * before the host has started, and leave to the host what only it knows: which track comes before
 * this one, what follows when nothing is reserved, and, while it forwards them, the device that
 * plays.
 */
@OptIn(UnstableApi::class)
internal class SystemControlsPlayer(
    private val local: Player,
    private val onSeeked: () -> Unit,
) : ForwardingSimpleBasePlayer(local) {
    private val forward get() = PlaybackHost.forward

    /** What the controls show in place of the local track. */
    private var remote: RemoteTrack? = null

    fun changed(remote: RemoteTrack?) {
        this.remote = remote
        if (forward) {
            // Also when it only waits for a call to end, which looks paused to the host.
            local.pause()
        }
        invalidateState()
    }

    /** The system knows the device that plays now, or not any more. */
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

    /** Comes before playing what failed or was stopped, which is not what plays while forwarding. */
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
                // Without it, the system shows a track that is not the one that plays.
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

    /** Whether a track follows other than this one again, which Next would not mean. */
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
