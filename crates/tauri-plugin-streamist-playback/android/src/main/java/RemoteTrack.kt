package app.streamist.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DeviceInfo
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer.MediaItemData
import androidx.media3.common.SimpleBasePlayer.PositionSupplier
import androidx.media3.common.SimpleBasePlayer.State
import androidx.media3.common.util.UnstableApi
import org.json.JSONObject

/** Snapshot of a track playing on another device, rendered and controlled via system media controls. */
@OptIn(UnstableApi::class)
internal class RemoteTrack(json: JSONObject) {
    private val item: MediaItem

    /** Remote device ID, display name, and client kind ("web", "windows", "android", or "cli"). */
    val id: String = json.getString("deviceId")
    val device: String = json.getString("device")
    val kind: String = json.getString("kind")

    private val durationMs: Long
    private val positionMs = json.getLong("positionMs")

    /** Local wall-clock timestamp (ms) when `positionMs` was recorded. */
    private val anchorAt = json.getLong("anchorAt")
    private val playing = json.getBoolean("playing")

    /** Remote device volume quantized to hardware volume steps (0..[STEPS]), or null if fixed. */
    var volume: Int? = if (json.isNull("volume")) null else steps(json.getDouble("volume"))

    init {
        val media = json.getJSONObject("media")
        durationMs = (media.getDouble("durationSeconds") * 1000.0).toLong()
        item = PlaybackMedia(media).item()
    }

    val output get() = Output(id, device, kind, volume)

    /** Appends the remote device name to the artist field when MediaRouter2 has no active session. */
    private fun metadata(known: Boolean): MediaMetadata {
        val metadata = item.mediaMetadata
        if (known) {
            return metadata
        }
        val artist = listOf(metadata.artist, device)
            .filterNot { it.isNullOrEmpty() }
            .joinToString(" · ")
        return metadata.buildUpon().setArtist(artist).build()
    }

    private fun position(): Long {
        val gone = if (playing) System.currentTimeMillis() - anchorAt else 0L
        return (positionMs + gone.coerceAtLeast(0L)).coerceIn(0L, durationMs.coerceAtLeast(0L))
    }

    /** Builds a Media3 player state; `session` is the MediaRouter2 routing controller ID (see [OutputDevices]). */
    fun state(session: String?): State {
        val metadata = metadata(known = session != null)
        val item = item.buildUpon().setMediaMetadata(metadata).build()
        val commands = Player.Commands.Builder().addAll(
            Player.COMMAND_PLAY_PAUSE,
            Player.COMMAND_SEEK_TO_NEXT,
            Player.COMMAND_SEEK_TO_PREVIOUS,
            Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
            Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
            Player.COMMAND_GET_TIMELINE,
            Player.COMMAND_GET_METADATA,
        )
        val device = DeviceInfo.Builder(DeviceInfo.PLAYBACK_TYPE_REMOTE)
        session?.let(device::setRoutingControllerId)
        val state = State.Builder()
        volume?.let {
            commands.addAll(
                Player.COMMAND_GET_DEVICE_VOLUME,
                Player.COMMAND_SET_DEVICE_VOLUME_WITH_FLAGS,
                Player.COMMAND_ADJUST_DEVICE_VOLUME_WITH_FLAGS,
            )
            device.setMaxVolume(STEPS)
            state.setDeviceVolume(it)
        }
        val position = position()
        return state
            .setAvailableCommands(commands.build())
            .setDeviceInfo(device.build())
            .setPlaylist(
                listOf(
                    MediaItemData.Builder(item.mediaId)
                        .setMediaItem(item)
                        .setMediaMetadata(metadata)
                        .setDurationUs(if (durationMs > 0) durationMs * 1000 else C.TIME_UNSET)
                        .setIsSeekable(true)
                        .build(),
                ),
            )
            .setPlaybackState(Player.STATE_READY)
            .setPlayWhenReady(playing, Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE)
            .setContentPositionMs(
                if (playing) {
                    PositionSupplier.getExtrapolating(position, 1f)
                } else {
                    PositionSupplier.getConstant(position)
                },
            )
            .build()
    }

    companion object {
        const val STEPS = 20

        fun steps(volume: Double) = Math.round(volume * STEPS).toInt().coerceIn(0, STEPS)

        fun fraction(steps: Int) = steps.coerceIn(0, STEPS).toDouble() / STEPS
    }
}
