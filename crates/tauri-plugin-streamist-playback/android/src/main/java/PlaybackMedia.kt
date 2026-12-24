package app.streamist.playback

import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONObject

private const val GAIN = "app.streamist.playback.gain"

/** Carries a track's gain with its metadata, to where the volume is applied. */
internal fun gainExtras(gain: Float) = Bundle().apply { putFloat(GAIN, gain) }

internal val MediaItem.gain: Float
    get() = mediaMetadata.extras?.getFloat(GAIN, 1f) ?: 1f

/** Media as the host describes it. */
internal class PlaybackMedia(private val json: JSONObject) {
    /** Names this load or reservation; the same source may play twice in a row. */
    val id: String = json.getString("item")

    private fun text(name: String): String? = if (json.isNull(name)) null else json.getString(name)

    fun metadata(): MediaMetadata = MediaMetadata.Builder()
        .setTitle(text("title"))
        .setArtist(text("artist"))
        .setAlbumTitle(text("album"))
        .setExtras(gainExtras(json.optDouble("gain", 1.0).toFloat()))
        .setArtworkUri(text("artwork")?.let(Uri::parse))
        .build()

    fun item(): MediaItem = MediaItem.Builder()
        .setUri(json.getString("source"))
        .setMediaId(id)
        .setMimeType(text("mediaType")?.ifBlank { null })
        .setMediaMetadata(metadata())
        .build()
}
