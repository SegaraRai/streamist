package app.streamist.playback

import android.content.Context
import android.net.Uri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import java.io.File

/** What played last, and where it stood, to go on from after the app was closed. */
internal class SavedPlayback(context: Context) {
    private val preferences =
        context.getSharedPreferences("streamist-playback", Context.MODE_PRIVATE)

    val account: String?
        get() = preferences.getString("account", null)

    val positionMs: Long
        get() = preferences.getLong("position", 0L)

    val volume: Float
        get() = preferences.getFloat("volume", 1f)

    /**
     * The track, unless it is gone or of another account than the one that the app plays for.
     * Signing out clears it.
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
            .setExtras(gainExtras(preferences.getFloat("gain", 1f)))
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
        // A track that ended starts over.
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
            .putFloat("gain", item.gain)
            .putFloat("volume", volume)
            .putLong("position", position.coerceAtLeast(0L))
            .apply()
    }

    fun clear() = preferences.edit().clear().apply()
}
