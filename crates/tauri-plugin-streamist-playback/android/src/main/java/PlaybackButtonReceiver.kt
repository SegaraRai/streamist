package app.streamist.playback

import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaButtonReceiver

/** Starts [PlaybackService] in response to headset or hardware media button intents. */
@OptIn(UnstableApi::class)
class PlaybackButtonReceiver : MediaButtonReceiver() {
    /** Avoid starting a foreground service when nothing is playable; Android kills idle FGS. */
    override fun shouldStartForegroundService(context: Context, intent: Intent): Boolean =
        PlaybackService.current()?.player?.currentMediaItem != null ||
            SavedPlayback(context).item(null) != null
}
