package app.streamist.playback

import android.app.ForegroundServiceStartNotAllowedException
import android.content.Context
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaNotification
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList

/**
 * Media3's default notification, which cannot crash the app once its artwork has loaded.
 *
 * Media3 then updates the notification again, and starts the service in the foreground if it counts
 * as playing, which includes playback on another device. Android refuses that while the app is in
 * the background. Media3 handles the refusal for every other update, but not for this one.
 */
@OptIn(UnstableApi::class)
internal class PlaybackNotificationProvider(
    context: Context,
    private val provider: MediaNotification.Provider =
        DefaultMediaNotificationProvider.Builder(context).build(),
) : MediaNotification.Provider by provider {
    override fun createNotification(
        mediaSession: MediaSession,
        mediaButtonPreferences: ImmutableList<CommandButton>,
        actionFactory: MediaNotification.ActionFactory,
        onNotificationChangedCallback: MediaNotification.Provider.Callback,
    ): MediaNotification =
        provider.createNotification(mediaSession, mediaButtonPreferences, actionFactory) {
            try {
                onNotificationChangedCallback.onNotificationChanged(it)
            } catch (error: ForegroundServiceStartNotAllowedException) {
                Log.w("Streamist", "The notification cannot show its artwork in the background", error)
            }
        }
}
