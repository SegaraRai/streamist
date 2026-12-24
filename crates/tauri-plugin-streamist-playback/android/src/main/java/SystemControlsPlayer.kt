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

    fun changed() {
        if (forward) {
            // Also when it only waits for a call to end, which looks paused to the host.
            local.pause()
        }
        invalidateState()
    }

    override fun getState(): State {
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
            // It is a position in the track that the system shows, not in the one that plays.
            else -> if (forward) {
                Futures.immediateVoidFuture()
            } else {
                super.handleSeek(mediaItemIndex, positionMs, seekCommand).also { onSeeked() }
            }
        }
    }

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
