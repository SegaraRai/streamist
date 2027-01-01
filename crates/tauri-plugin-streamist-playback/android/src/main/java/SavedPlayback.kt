package app.streamist.playback

import android.content.Context
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import java.io.File

/** Persists the last played track, position, and volume in SharedPreferences for background resumption. */
internal class SavedPlayback(context: Context) {
    private val preferences =
        context.getSharedPreferences("streamist-playback", Context.MODE_PRIVATE)

    val account: String?
        get() = preferences.getString("account", null)

    val positionMs: Long
        get() = preferences.getLong("position", 0L)

    /** See [MediaItem.page]. */
    val page: String?
        get() = preferences.getString("page", null)

    val volume: Float
        get() = preferences.getFloat("volume", 1f)

    /**
     * Returns the saved track if its source is still playable and matches `playingFor` (when
     * specified). Cleared on sign-out.
     */
    fun item(playingFor: String?): MediaItem? {
        val source = preferences.getString("source", null) ?: return null
        if (playingFor != null && playingFor != account) {
            return null
        }
        val uri = Uri.parse(source)
        val playable = when (uri.scheme) {
            "file" -> uri.path?.let { File(it).isFile } == true
            else -> uri.isMediaFile
        }
        if (!playable) {
            return null
        }
        val metadata = MediaMetadata.Builder()
            .setTitle(preferences.getString("title", ""))
            .setArtist(preferences.getString("artist", ""))
            .setAlbumTitle(preferences.getString("album", ""))
            .setExtras(trackExtras(preferences.getFloat("gain", 1f), page))
            .apply {
                preferences.getString("artwork", null)?.let { setArtworkUri(Uri.parse(it)) }
            }
            .build()
        return MediaItem.Builder()
            .setUri(source)
            .setMediaId(preferences.getString("item", null) ?: source)
            .setMediaMetadata(metadata)
            .build()
    }

    fun save(player: Player, account: String, volume: Float) {
        val item = player.currentMediaItem ?: return
        val source = item.localConfiguration?.uri?.toString() ?: return
        val metadata = item.mediaMetadata
        // Reset position to 0 when the track finished playing.
        val position =
            if (player.playbackState == Player.STATE_ENDED) 0L else player.currentPosition
        preferences.edit()
            .putString("account", account)
            .putString("item", item.mediaId)
            .putString("source", source)
            .putString("title", metadata.title?.toString().orEmpty())
            .putString("artist", metadata.artist?.toString().orEmpty())
            .putString("album", metadata.albumTitle?.toString().orEmpty())
            .putString("artwork", metadata.artworkUri?.toString())
            .putString("page", item.page)
            .putFloat("gain", item.gain)
            .putFloat("volume", volume)
            .putLong("position", position.coerceAtLeast(0L))
            .apply()
    }

    fun clear() = preferences.edit().clear().apply()
}
