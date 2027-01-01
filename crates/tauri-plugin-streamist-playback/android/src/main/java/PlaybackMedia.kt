package app.streamist.playback

import android.net.Uri
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONObject

private const val GAIN = "app.streamist.playback.gain"

private const val PAGE = "app.streamist.playback.page"

/** Bundles what a media item has beyond Media3's metadata: its gain and its album's page. */
internal fun trackExtras(gain: Float, page: String?) = Bundle().apply {
    putFloat(GAIN, gain)
    putString(PAGE, page)
}

internal val MediaItem.gain: Float
    get() = mediaMetadata.extras?.getFloat(GAIN, 1f) ?: 1f

/** Path of the page that shows the track's album, or null if it has none; see [PlayingPage]. */
internal val MediaItem.page: String?
    get() = mediaMetadata.extras?.getString(PAGE)

/** Deserializes a track payload sent by the Rust playback host into Media3 types. */
internal class PlaybackMedia(private val json: JSONObject) {
    /** Unique ID for this playback load/reservation (the same source URL may play consecutively). */
    val id: String = json.getString("item")

    private fun text(name: String): String? = if (json.isNull(name)) null else json.getString(name)

    fun metadata(): MediaMetadata = MediaMetadata.Builder()
        .setTitle(text("title"))
        .setArtist(text("artist"))
        .setAlbumTitle(text("album"))
        .setExtras(trackExtras(json.optDouble("gain", 1.0).toFloat(), text("page")))
        .setArtworkUri(text("artwork")?.let(Uri::parse))
        .build()

    fun item(): MediaItem = MediaItem.Builder()
        .setUri(json.getString("source"))
        .setMediaId(id)
        .setMimeType(text("mediaType")?.ifBlank { null })
        .setMediaMetadata(metadata())
        .build()
}
