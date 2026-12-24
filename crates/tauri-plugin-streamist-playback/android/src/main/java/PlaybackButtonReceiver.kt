package app.streamist.playback

import android.content.Context
import android.content.Intent
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaButtonReceiver

/** Starts the playback service when a headset or another media key asks for music. */
@OptIn(UnstableApi::class)
class PlaybackButtonReceiver : MediaButtonReceiver() {
    /** Android ends an app whose service it started for playback and that then plays nothing. */
    override fun shouldStartForegroundService(context: Context, intent: Intent): Boolean =
        PlaybackService.current()?.player?.currentMediaItem != null ||
            SavedPlayback(context).item(null) != null
}
