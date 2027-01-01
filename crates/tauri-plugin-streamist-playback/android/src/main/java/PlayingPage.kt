package app.streamist.playback

import android.app.PendingIntent
import android.content.Context
import android.content.Intent

private const val OPEN_PLAYING = "app.streamist.playback.OPEN_PLAYING"

/**
 * Opens the album of the playing track when the user taps the media notification. The intent names
 * no track: which one plays is looked up at the tap, so the notification never leads to an old one.
 */
object PlayingPage {
    internal fun intent(context: Context): PendingIntent? {
        // The launcher's intent, so that Android treats both starts alike.
        val intent = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?.putExtra(OPEN_PLAYING, true)
            ?: return null
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Called by `MainActivity` with each intent it is started with
     * (`apps/native/scripts/prepare-android-project.ts`).
     */
    fun opened(context: Context, intent: Intent) {
        // The recent apps repeat the intent that once started the app.
        val repeated = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        if (repeated || !intent.getBooleanExtra(OPEN_PLAYING, false)) {
            return
        }
        val service = PlaybackService.current()
        val page = if (service == null) SavedPlayback(context).page else service.page
        page?.let(PlaybackHost::open)
    }
}
