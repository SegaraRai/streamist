package app.streamist.playback

import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONObject

private const val GAIN = "app.streamist.playback.gain"

/** Bundles ReplayGain/track gain metadata so volume adjustment can read it per item. */
internal fun gainExtras(gain: Float) = Bundle().apply { putFloat(GAIN, gain) }

internal val MediaItem.gain: Float
    get() = mediaMetadata.extras?.getFloat(GAIN, 1f) ?: 1f

/** Deserializes a track payload sent by the Rust playback host into Media3 types. */
internal class PlaybackMedia(private val json: JSONObject) {
    /** Unique ID for this playback load/reservation (the same source URL may play consecutively). */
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
