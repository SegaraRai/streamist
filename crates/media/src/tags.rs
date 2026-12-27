//! Source tags and embedded artwork, read with symphonia's container and metadata readers.
//!
//! Formats symphonia cannot demux (APE, TAK, TTA, WavPack) carry APEv2 or ID3 tags, which are
//! read with the standalone metadata readers at the positions those formats use.

use std::{
    borrow::Cow,
    collections::HashMap,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use symphonia::core::{
    formats::{FormatOptions, FormatReader, probe::Hint},
    io::MediaSourceStream,
    meta::{
        MetadataContainer, MetadataOptions, MetadataReader, MetadataRevision, RawValue,
        StandardTag, StandardVisualKey, Tag, Visual,
    },
};
use symphonia_metadata::{ape::ApeReader, id3v1::Id3v1Reader, id3v2::Id3v2Reader};

use super::audio::Container;
use crate::contract::{RawTag, SourceMetadata};

/// Longest value kept, in bytes. Lyrics, logs and embedded CUE sheets fit well within it.
const MAX_VALUE_BYTES: usize = 64 * 1024;
/// Total raw tag text kept per file, in bytes: results pass through stores limited to 1 MiB.
const MAX_RAW_BYTES: usize = 256 * 1024;
/// Longest embedded CUE sheet kept, matching the external CUE sheet upload limit.
const MAX_CUE_BYTES: usize = 1024 * 1024;

pub struct Picture {
    pub data: Vec<u8>,
    pub media_type: Option<String>,
    /// Picture role (e.g., `front_cover`), if specified by the tags.
    pub kind: Option<&'static str>,
}

pub struct SourceTags {
    pub metadata: SourceMetadata,
    /// Every distinct embedded picture, front covers first and the rest as the file stores them.
    pub pictures: Vec<Picture>,
    /// Raw bytes of an embedded `CUESHEET` tag, when present.
    pub embedded_cue: Option<Vec<u8>>,
}

/// Read tags and the preferred embedded picture. Unreadable metadata yields empty tags rather
/// than failing the job, matching how missing tags are treated.
pub fn read(path: &Path) -> SourceTags {
    // Formats decoded outside symphonia keep their tags before and after the audio.
    let revisions = match Container::detect(path) {
        Ok(Container::Other) => container_revisions(path),
        Ok(_) => raw_revisions(path),
        Err(_) => Vec::new(),
    };
    from_revisions(&revisions, Some(path))
}

/// Reuse the demuxer that will decode the first range, including its metadata probe.
pub(crate) fn read_open(path: &Path, format: Option<&mut dyn FormatReader>) -> SourceTags {
    let revisions = match format {
        Some(format) => revisions_from_format(format),
        None => raw_revisions(path),
    };
    from_revisions(&revisions, Some(path))
}

fn from_revisions(revisions: &[MetadataRevision], path: Option<&Path>) -> SourceTags {
    let mut fields = Fields::default();
    let mut raw_tags = RawTags::default();
    let mut visuals = Vec::new();
    let mut embedded_cue = None;
    // ID3v1 cuts text at 30 bytes, so any other tag format in the file overrides it.
    let (legacy, current): (Vec<_>, Vec<_>) = revisions
        .iter()
        .partition(|revision| revision.info.short_name == "id3v1");
    for revision in legacy.into_iter().chain(current) {
        let containers = std::iter::once(&revision.media)
            .chain(revision.per_track.iter().map(|track| &track.metadata));
        for container in containers {
            fields.merge(Fields::read(container));
            raw_tags.add(revision.info.short_name, container);
            visuals.extend(container.visuals.iter());
            if let Some(cue) =
                embedded_cue_from_container(revision.info.short_name, container, path)
            {
                embedded_cue = Some(cue);
            }
        }
    }
    if embedded_cue.is_none()
        && let Some(path) = path
    {
        embedded_cue = raw_apev2_cuesheet(path)
            .or_else(|| raw_flac_vorbis_cuesheet(path))
            .filter(|bytes| !bytes.is_empty() && bytes.len() <= MAX_CUE_BYTES);
    }
    SourceTags {
        metadata: SourceMetadata {
            raw_tags: raw_tags.tags,
            ..fields.finish()
        },
        pictures: pictures(&visuals),
        embedded_cue,
    }
}

fn container_revisions(path: &Path) -> Vec<MetadataRevision> {
    let Ok(file) = File::open(path) else {
        return Vec::new();
    };
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let Ok(mut format) = symphonia::default::get_probe().probe(
        &Hint::new(),
        stream,
        FormatOptions::default(),
        MetadataOptions::default(),
    ) else {
        return Vec::new();
    };
    revisions_from_format(format.as_mut())
}

fn revisions_from_format(format: &mut dyn FormatReader) -> Vec<MetadataRevision> {
    let mut metadata = format.metadata();
    let mut revisions = Vec::new();
    while let Some(revision) = metadata.pop() {
        revisions.push(revision);
    }
    revisions.extend(metadata.current().cloned());
    revisions
}

fn raw_revisions(path: &Path) -> Vec<MetadataRevision> {
    let mut revisions = Vec::new();
    let Some(mut stream) = open_stream(path) else {
        return revisions;
    };
    let Some(len) = std::fs::metadata(path).ok().map(|metadata| metadata.len()) else {
        return revisions;
    };
    let mut magic = [0; 3];
    if std::io::Read::read_exact(&mut stream, &mut magic).is_ok()
        && &magic == b"ID3"
        && let Some(stream) = seek(path, 0)
    {
        revisions.extend(read_with(Id3v2Reader::try_new(
            stream,
            MetadataOptions::default(),
        )));
    }
    let has_id3v1 = len >= 128 && peek(path, len - 128, 3).as_deref() == Some(b"TAG".as_slice());
    if has_id3v1 && let Some(stream) = seek(path, len - 128) {
        revisions.extend(read_with(Id3v1Reader::try_new(
            stream,
            MetadataOptions::default(),
        )));
    }
    // An APEv2 footer sits at the very end, or just before an ID3v1 tag; it takes precedence.
    let footer = len.checked_sub(if has_id3v1 { 160 } else { 32 });
    if let Some(footer) =
        footer.filter(|&at| peek(path, at, 8).as_deref() == Some(b"APETAGEX".as_slice()))
        && let Some(stream) = seek(path, footer)
    {
        revisions.extend(read_with(ApeReader::try_new(
            stream,
            MetadataOptions::default(),
        )));
    }
    revisions
}

fn open_stream(path: &Path) -> Option<MediaSourceStream<'static>> {
    let file = File::open(path).ok()?;
    Some(MediaSourceStream::new(Box::new(file), Default::default()))
}

fn seek(path: &Path, offset: u64) -> Option<MediaSourceStream<'static>> {
    let mut stream = open_stream(path)?;
    std::io::Seek::seek(&mut stream, SeekFrom::Start(offset)).ok()?;
    Some(stream)
}

fn peek(path: &Path, offset: u64, len: usize) -> Option<Vec<u8>> {
    let mut stream = seek(path, offset)?;
    let mut bytes = vec![0; len];
    std::io::Read::read_exact(&mut stream, &mut bytes).ok()?;
    Some(bytes)
}

fn read_with<R: MetadataReader>(
    reader: symphonia::core::errors::Result<R>,
) -> Option<MetadataRevision> {
    Some(reader.ok()?.read_all().ok()?.revision)
}

/// Field values from standard tags, with raw keys as a fallback for files symphonia does not map.
#[derive(Default)]
struct Fields {
    standard: HashMap<&'static str, Vec<String>>,
    raw: HashMap<&'static str, Vec<String>>,
}

impl Fields {
    fn read(container: &MetadataContainer) -> Self {
        let mut fields = Self::default();
        for tag in &container.tags {
            fields.add(tag);
        }
        fields
    }

    /// A later tag block replaces the fields it has, rather than repeating their values.
    fn merge(&mut self, later: Self) {
        self.standard.extend(later.standard);
        self.raw.extend(later.raw);
    }

    fn add(&mut self, tag: &Tag) {
        let (target, field, values) = if let Some(standard) = &tag.std {
            let Some((field, value)) = standard_field(standard, tag) else {
                return;
            };
            (&mut self.standard, field, vec![value])
        } else if let Some(field) = id3v2_field(&tag.raw.key) {
            (&mut self.standard, field, raw_values(&tag.raw.value))
        } else if let Some(field) = raw_field(tag) {
            (&mut self.raw, field, raw_values(&tag.raw.value))
        } else {
            return;
        };
        for value in values {
            let value = match field {
                "comment" | "description" | "lyrics" | "synced_lyrics" => normalize_text(&value),
                _ => normalize_line(&value),
            };
            let known = target.entry(field).or_default();
            if let Some(value) = value.filter(|value| !known.contains(value)) {
                known.push(value);
            }
        }
        if target.get(field).is_some_and(Vec::is_empty) {
            target.remove(field);
        }
    }

    fn all(&self, fields: &[&'static str]) -> &[String] {
        fields
            .iter()
            .find_map(|field| self.standard.get(field).or_else(|| self.raw.get(field)))
            .map_or(&[], Vec::as_slice)
    }

    fn first(&self, fields: &[&'static str]) -> Option<String> {
        self.all(fields).first().cloned()
    }

    fn joined(&self, fields: &[&'static str], separator: &str) -> Option<String> {
        let values = self.all(fields);
        (!values.is_empty()).then(|| values.join(separator))
    }

    /// Returns all values when multiple exist; returns empty for a single value (covered by the
    /// singular field).
    fn several(&self, fields: &[&'static str]) -> Vec<String> {
        match self.all(fields) {
            [] | [_] => Vec::new(),
            names => names.to_vec(),
        }
    }

    fn position(&self, field: &'static str) -> Option<u16> {
        self.first(&[field])?.split('/').next()?.trim().parse().ok()
    }

    fn bpm(&self) -> Option<f64> {
        self.first(&["bpm"])?
            .replace(',', ".")
            .parse()
            .ok()
            .filter(|bpm: &f64| bpm.is_finite() && *bpm > 0.0)
    }

    fn finish(self) -> SourceMetadata {
        SourceMetadata {
            title: self.first(&["title"]),
            album: self.first(&["album"]),
            artist: self.first(&["artist"]),
            album_artist: self.first(&["album_artist"]),
            track_number: self.position("track"),
            disc_number: self.position("disc"),
            genre: self.joined(&["genre"], "; "),
            date: self.first(&["date", "year"]),
            comment: self.joined(&["comment", "description"], "\n"),
            isrc: self.first(&["isrc"]),
            songwriter: self.first(&["songwriter", "writer"]),
            composer: self.first(&["composer"]),
            lyricist: self.first(&["lyricist"]),
            artists: self.several(&["artist"]),
            album_artists: self.several(&["album_artist"]),
            songwriters: self.several(&["songwriter", "writer"]),
            composers: self.several(&["composer"]),
            lyricists: self.several(&["lyricist"]),
            lyrics: self.first(&["synced_lyrics", "lyrics"]),
            bpm: self.bpm(),
            raw_tags: Vec::new(),
        }
    }
}

fn standard_field(standard: &StandardTag, tag: &Tag) -> Option<(&'static str, String)> {
    Some(match standard {
        StandardTag::TrackTitle(value) => ("title", value.to_string()),
        StandardTag::Album(value) => ("album", value.to_string()),
        // MP4's freeform ARTISTS splits up the names that the artist tag already gives.
        StandardTag::Artist(_) if last_key_part(&tag.raw.key).eq_ignore_ascii_case("artists") => {
            return None;
        }
        StandardTag::Artist(value) => ("artist", value.to_string()),
        StandardTag::AlbumArtist(value) => ("album_artist", value.to_string()),
        StandardTag::TrackNumber(value) => ("track", value.to_string()),
        StandardTag::DiscNumber(value) => ("disc", value.to_string()),
        StandardTag::Genre(value) => ("genre", value.to_string()),
        // ID3v2.3 keeps the day and month apart from the year, as DDMM.
        StandardTag::RecordingDate(_) if tag.raw.key == "TDAT" => return None,
        StandardTag::RecordingDate(value) | StandardTag::ReleaseDate(value) => {
            ("date", value.to_string())
        }
        StandardTag::RecordingYear(value) | StandardTag::ReleaseYear(value) => {
            ("year", value.to_string())
        }
        // iTunes keeps volume and gapless data in comments with descriptions such as iTunNORM.
        StandardTag::Comment(_)
            if sub_field(tag, "SHORT_DESCRIPTION")
                .is_some_and(|description| description.starts_with("iTun")) =>
        {
            return None;
        }
        StandardTag::Comment(value) => ("comment", value.to_string()),
        StandardTag::Description(value) => ("description", value.to_string()),
        StandardTag::IdentIsrc(value) => ("isrc", value.to_string()),
        StandardTag::Composer(value) => ("composer", value.to_string()),
        StandardTag::Lyricist(value) => ("lyricist", value.to_string()),
        StandardTag::Writer(value) => ("writer", value.to_string()),
        StandardTag::Lyrics(value) => ("lyrics", value.to_string()),
        StandardTag::Bpm(value) => ("bpm", value.to_string()),
        _ => return None,
    })
}

/// The field of an ID3v2 frame that symphonia leaves unmapped: one with several values, or with
/// a value it could not parse, such as a fractional BPM.
fn id3v2_field(key: &str) -> Option<&'static str> {
    Some(match key {
        "TIT2" => "title",
        "TALB" => "album",
        "TPE1" => "artist",
        "TPE2" => "album_artist",
        "TCON" => "genre",
        "TDRC" | "TDRL" => "date",
        "TYER" => "year",
        "TSRC" => "isrc",
        "TCOM" => "composer",
        "TEXT" => "lyricist",
        "TBPM" => "bpm",
        _ => return None,
    })
}

fn raw_field(tag: &Tag) -> Option<&'static str> {
    // A user-defined ID3v2 frame is named by its description, and a freeform MP4 one by the last
    // part of `com.apple.iTunes:NAME`.
    let key = match tag.raw.key.as_str() {
        "TXXX" => sub_field(tag, "DESCRIPTION")?,
        key => Cow::Borrowed(last_key_part(key)),
    };
    Some(match normalize_key(&key).as_str() {
        "title" => "title",
        "album" => "album",
        "artist" => "artist",
        "albumartist" | "albumartists" => "album_artist",
        "track" | "tracknumber" => "track",
        "disc" | "discnumber" => "disc",
        "genre" => "genre",
        "date" => "date",
        "year" => "year",
        "comment" => "comment",
        "description" => "description",
        "isrc" => "isrc",
        "songwriter" => "songwriter",
        "composer" => "composer",
        "lyricist" => "lyricist",
        "writer" => "writer",
        // FFmpeg writes MP3 lyrics as a user-defined frame named `USLT`.
        "lyrics" | "unsyncedlyrics" | "uslt" => "lyrics",
        // LRC, which some programs write beside the plain lyrics.
        "syncedlyrics" => "synced_lyrics",
        "bpm" | "tempo" | "tmpo" => "bpm",
        _ => return None,
    })
}

/// Tags as the file wrote them, up to [`MAX_RAW_BYTES`].
#[derive(Default)]
struct RawTags {
    tags: Vec<RawTag>,
    bytes: usize,
}

impl RawTags {
    fn add(&mut self, format: &str, container: &MetadataContainer) {
        for tag in &container.tags {
            for value in raw_values(&tag.raw.value) {
                let value = truncate(value.trim_matches('\0'), MAX_VALUE_BYTES);
                if value.is_empty() {
                    continue;
                }
                let raw = RawTag {
                    format: format.to_owned(),
                    key: tag.raw.key.clone(),
                    description: ["DESCRIPTION", "SHORT_DESCRIPTION", "OWNER"]
                        .iter()
                        .find_map(|field| sub_field(tag, field))
                        .map(Cow::into_owned)
                        .filter(|description| !description.is_empty()),
                    language: sub_field(tag, "LANGUAGE").map(Cow::into_owned),
                    value: value.to_owned(),
                };
                let bytes = raw.key.len()
                    + raw.description.as_ref().map_or(0, String::len)
                    + raw.value.len();
                // symphonia repeats a tag for each meaning it has, as with track `3/12`.
                if self.bytes + bytes <= MAX_RAW_BYTES && !self.tags.contains(&raw) {
                    self.bytes += bytes;
                    self.tags.push(raw);
                }
            }
        }
    }
}

/// The text values of a tag. Binary data is dropped unless it is text, as MusicBrainz's ID is.
fn raw_values(value: &RawValue) -> Vec<String> {
    match value {
        RawValue::StringList(values) => values.to_vec(),
        RawValue::Binary(bytes) => std::str::from_utf8(bytes)
            .ok()
            .filter(|text| !text.contains(|char: char| char.is_control()))
            .map(|text| vec![text.to_owned()])
            .unwrap_or_default(),
        RawValue::Flag => vec!["1".to_owned()],
        value => vec![value.to_string()],
    }
}

fn sub_field<'a>(tag: &'a Tag, name: &str) -> Option<Cow<'a, str>> {
    let field = tag
        .raw
        .sub_fields
        .as_ref()?
        .iter()
        .find(|field| field.field == name)?;
    Some(match &field.value {
        RawValue::String(value) => Cow::Borrowed(value.as_str()),
        value => Cow::Owned(value.to_string()),
    })
}

fn last_key_part(key: &str) -> &str {
    key.rsplit(':').next().unwrap_or(key)
}

fn normalize_key(key: &str) -> String {
    key.chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect()
}

fn normalize_line(value: &str) -> Option<String> {
    let normalized = value
        .split(|char: char| char.is_whitespace() || char == '\0')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (!normalized.is_empty()).then(|| truncate(&normalized, MAX_VALUE_BYTES).to_owned())
}

/// Text whose line breaks matter: they become `\n`, and only the edges are trimmed.
fn normalize_text(value: &str) -> Option<String> {
    let normalized = value
        .replace('\0', "")
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let trimmed = truncate(normalized.trim(), MAX_VALUE_BYTES);
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

fn truncate(value: &str, max_bytes: usize) -> &str {
    &value[..value.floor_char_boundary(max_bytes)]
}

fn is_cuesheet_tag(tag: &Tag) -> bool {
    match tag.raw.key.as_str() {
        "TXXX" => sub_field(tag, "DESCRIPTION")
            .is_some_and(|description| description.trim().eq_ignore_ascii_case("cuesheet")),
        key => last_key_part(key).trim().eq_ignore_ascii_case("cuesheet"),
    }
}

/// Extract raw bytes of an embedded `CUESHEET` tag. When a tag reader decoded invalid UTF-8
/// lossily (yielding U+FFFD), read the raw bytes directly from the container so downstream
/// encoding detection can offer the exact legacy encodings.
fn embedded_cue_from_container(
    format: &str,
    container: &MetadataContainer,
    path: Option<&Path>,
) -> Option<Vec<u8>> {
    let mut found = None;
    for tag in &container.tags {
        if !is_cuesheet_tag(tag) {
            continue;
        }
        let bytes = match &tag.raw.value {
            RawValue::Binary(bytes) => Some(bytes.to_vec()),
            RawValue::String(text) => Some(cuesheet_text_bytes(format, text, path)),
            RawValue::StringList(values) => values
                .iter()
                .find(|value| !value.trim().is_empty())
                .map(|text| cuesheet_text_bytes(format, text, path)),
            _ => None,
        };
        if let Some(mut bytes) = bytes {
            while bytes.last() == Some(&0) {
                bytes.pop();
            }
            if !bytes.is_empty() && bytes.len() <= MAX_CUE_BYTES {
                found = Some(bytes);
            }
        }
    }
    found
}

fn cuesheet_text_bytes(format: &str, text: &str, path: Option<&Path>) -> Vec<u8> {
    if format == "id3v2"
        && text.chars().any(|ch| u32::from(ch) >= 0x80)
        && let Some(bytes) = text.chars().map(win1252_byte).collect::<Option<Vec<u8>>>()
    {
        return bytes;
    }
    if text.contains('\u{FFFD}')
        && let Some(path) = path
    {
        let raw = match format {
            "vorbis" => raw_flac_vorbis_cuesheet(path),
            "ape" => raw_apev2_cuesheet(path),
            "id3v2" => raw_id3v2_cuesheet(path),
            _ => None,
        };
        if let Some(bytes) = raw {
            return bytes;
        }
    }
    text.as_bytes().to_vec()
}

/// Invert symphonia's ISO-8859-1 / Windows-1252 decoding of ID3v2 Latin-1 text frames.
fn win1252_byte(ch: char) -> Option<u8> {
    let code = u32::from(ch);
    if code <= 0xff {
        return Some(code as u8);
    }
    Some(match ch {
        '\u{20AC}' => 0x80,
        '\u{201A}' => 0x82,
        '\u{0192}' => 0x83,
        '\u{201E}' => 0x84,
        '\u{2026}' => 0x85,
        '\u{2020}' => 0x86,
        '\u{2021}' => 0x87,
        '\u{02C6}' => 0x88,
        '\u{2030}' => 0x89,
        '\u{0160}' => 0x8A,
        '\u{2039}' => 0x8B,
        '\u{0152}' => 0x8C,
        '\u{017D}' => 0x8E,
        '\u{2018}' => 0x91,
        '\u{2019}' => 0x92,
        '\u{201C}' => 0x93,
        '\u{201D}' => 0x94,
        '\u{2022}' => 0x95,
        '\u{2013}' => 0x96,
        '\u{2014}' => 0x97,
        '\u{02DC}' => 0x98,
        '\u{2122}' => 0x99,
        '\u{0161}' => 0x9A,
        '\u{203A}' => 0x9B,
        '\u{0153}' => 0x9C,
        '\u{017E}' => 0x9E,
        '\u{0178}' => 0x9F,
        _ => return None,
    })
}

/// Read raw `CUESHEET` bytes from a FLAC Vorbis comment block without UTF-8 conversion.
fn raw_flac_vorbis_cuesheet(path: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let mut head = [0u8; 10];
    file.read_exact(&mut head).ok()?;
    if &head[..3] == b"ID3" {
        let size = head[6..10]
            .iter()
            .fold(0u64, |size, byte| (size << 7) | u64::from(byte & 0x7f));
        let footer = if head[5] & 0x10 != 0 { 10 } else { 0 };
        file.seek(SeekFrom::Start(10 + size + footer)).ok()?;
        let mut magic = [0u8; 4];
        file.read_exact(&mut magic).ok()?;
        if &magic != b"fLaC" {
            return None;
        }
    } else if &head[..4] == b"fLaC" {
        file.seek(SeekFrom::Start(4)).ok()?;
    } else {
        return None;
    }

    loop {
        let mut header = [0u8; 4];
        file.read_exact(&mut header).ok()?;
        let is_last = (header[0] & 0x80) != 0;
        let block_type = header[0] & 0x7f;
        let length =
            ((header[1] as usize) << 16) | ((header[2] as usize) << 8) | (header[3] as usize);
        if block_type == 4 && length <= 4 * 1024 * 1024 {
            let mut block = vec![0u8; length];
            file.read_exact(&mut block).ok()?;
            return parse_vorbis_comment_cuesheet(&block);
        }
        if is_last {
            return None;
        }
        file.seek(SeekFrom::Current(length as i64)).ok()?;
    }
}

fn parse_vorbis_comment_cuesheet(block: &[u8]) -> Option<Vec<u8>> {
    let mut pos = 0usize;
    let vendor_len = u32::from_le_bytes(block.get(pos..pos + 4)?.try_into().ok()?) as usize;
    pos = pos.checked_add(4)?.checked_add(vendor_len)?;
    let count = u32::from_le_bytes(block.get(pos..pos + 4)?.try_into().ok()?) as usize;
    pos = pos.checked_add(4)?;
    for _ in 0..count {
        let len = u32::from_le_bytes(block.get(pos..pos + 4)?.try_into().ok()?) as usize;
        pos = pos.checked_add(4)?;
        let entry = block.get(pos..pos.checked_add(len)?)?;
        pos += len;
        if let Some(eq) = entry.iter().position(|&b| b == b'=')
            && entry[..eq].eq_ignore_ascii_case(b"cuesheet")
        {
            return Some(entry[eq + 1..].to_vec());
        }
    }
    None
}

/// Read raw `TXXX` `CUESHEET` bytes from a leading ID3v2.3/v2.4 tag when Latin-1 decoding lost bytes.
fn raw_id3v2_cuesheet(path: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let mut header = [0u8; 10];
    file.read_exact(&mut header).ok()?;
    if &header[..3] != b"ID3" || !(3..=4).contains(&header[3]) {
        return None;
    }
    let version = header[3];
    let tag_size = header[6..10]
        .iter()
        .fold(0usize, |size, &byte| (size << 7) | usize::from(byte & 0x7f));
    if tag_size > 4 * 1024 * 1024 {
        return None;
    }
    let mut body = vec![0u8; tag_size];
    file.read_exact(&mut body).ok()?;
    let mut pos = 0usize;
    while pos + 10 <= body.len() {
        let id = &body[pos..pos + 4];
        if id == [0; 4] {
            break;
        }
        let size = if version == 4 {
            body[pos + 4..pos + 8]
                .iter()
                .fold(0usize, |acc, &byte| (acc << 7) | usize::from(byte & 0x7f))
        } else {
            u32::from_be_bytes(body[pos + 4..pos + 8].try_into().ok()?) as usize
        };
        let end = pos.checked_add(10)?.checked_add(size)?;
        let data = body.get(pos + 10..end)?;
        pos = end;
        if id == b"TXXX" && !data.is_empty() && matches!(data[0], 0 | 3) {
            let rest = &data[1..];
            if let Some(nul) = rest.iter().position(|&b| b == 0)
                && rest[..nul].eq_ignore_ascii_case(b"cuesheet")
            {
                let mut value = rest[nul + 1..].to_vec();
                while value.last() == Some(&0) {
                    value.pop();
                }
                return Some(value);
            }
        }
    }
    None
}

/// Read raw `CUESHEET` bytes from an APEv2 tag footer without UTF-8 conversion.
fn raw_apev2_cuesheet(path: &Path) -> Option<Vec<u8>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let has_id3v1 = len >= 128 && peek(path, len - 128, 3).as_deref() == Some(b"TAG".as_slice());
    let footer_pos = len.checked_sub(if has_id3v1 { 160 } else { 32 })?;
    let mut footer = [0u8; 32];
    file.seek(SeekFrom::Start(footer_pos)).ok()?;
    file.read_exact(&mut footer).ok()?;
    if &footer[..8] != b"APETAGEX" {
        return None;
    }
    let tag_size = u32::from_le_bytes(footer[12..16].try_into().ok()?) as u64;
    let item_count = u32::from_le_bytes(footer[16..20].try_into().ok()?) as usize;
    if !(32..=4 * 1024 * 1024).contains(&tag_size) {
        return None;
    }
    let items_start = footer_pos.checked_add(32)?.checked_sub(tag_size)?;
    let items_len = (tag_size - 32) as usize;
    let mut buf = vec![0u8; items_len];
    file.seek(SeekFrom::Start(items_start)).ok()?;
    file.read_exact(&mut buf).ok()?;
    let mut pos = 0usize;
    for _ in 0..item_count {
        let value_len = u32::from_le_bytes(buf.get(pos..pos + 4)?.try_into().ok()?) as usize;
        pos = pos.checked_add(8)?;
        let nul = buf.get(pos..)?.iter().position(|&b| b == 0)?;
        let key = &buf[pos..pos + nul];
        pos = pos.checked_add(nul + 1)?;
        let value = buf.get(pos..pos.checked_add(value_len)?)?;
        pos += value_len;
        if key.eq_ignore_ascii_case(b"cuesheet") {
            return Some(value.to_vec());
        }
    }
    None
}

/// The distinct pictures, front covers first; a file often stores one twice, in two tag formats.
fn pictures(visuals: &[&Visual]) -> Vec<Picture> {
    let front = |visual: &&&Visual| visual.usage == Some(StandardVisualKey::FrontCover);
    let ordered = visuals
        .iter()
        .filter(front)
        .chain(visuals.iter().filter(|visual| !front(visual)));
    let mut pictures: Vec<Picture> = Vec::new();
    for visual in ordered {
        if visual.data.is_empty() || pictures.iter().any(|known| *known.data == *visual.data) {
            continue;
        }
        pictures.push(Picture {
            data: visual.data.to_vec(),
            media_type: visual.media_type.clone(),
            kind: visual.usage.map(picture_kind),
        });
    }
    pictures
}

/// Maps an ID3v2/FLAC picture type to its canonical role string.
fn picture_kind(key: StandardVisualKey) -> &'static str {
    match key {
        StandardVisualKey::FileIcon => "file_icon",
        StandardVisualKey::OtherIcon => "other_icon",
        StandardVisualKey::FrontCover => "front_cover",
        StandardVisualKey::BackCover => "back_cover",
        StandardVisualKey::Leaflet => "leaflet",
        StandardVisualKey::Media => "media",
        StandardVisualKey::LeadArtistPerformerSoloist => "lead_artist",
        StandardVisualKey::ArtistPerformer => "artist",
        StandardVisualKey::Conductor => "conductor",
        StandardVisualKey::BandOrchestra => "band",
        StandardVisualKey::Composer => "composer",
        StandardVisualKey::Lyricist => "lyricist",
        StandardVisualKey::RecordingLocation => "recording_location",
        StandardVisualKey::RecordingSession => "recording_session",
        StandardVisualKey::Performance => "performance",
        StandardVisualKey::ScreenCapture => "screen_capture",
        StandardVisualKey::Illustration => "illustration",
        StandardVisualKey::BandArtistLogo => "band_logo",
        StandardVisualKey::PublisherStudioLogo => "publisher_logo",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use symphonia::core::{io::BufReader, meta::MetadataBuilder};
    use symphonia_metadata::embedded::vorbis::{VORBIS_COMMENT_METADATA_INFO, read_vorbis_comment};

    use super::*;

    /// The metadata of a file that holds these Vorbis comments.
    fn vorbis(comments: &[&str]) -> SourceMetadata {
        let mut block = 0_u32.to_le_bytes().to_vec();
        block.extend((comments.len() as u32).to_le_bytes());
        for comment in comments {
            block.extend((comment.len() as u32).to_le_bytes());
            block.extend(comment.as_bytes());
        }
        let mut builder = MetadataBuilder::new(VORBIS_COMMENT_METADATA_INFO);
        read_vorbis_comment(&mut BufReader::new(&block), &mut builder, &mut Vec::new()).unwrap();
        from_revisions(&[builder.build()], None).metadata
    }

    fn frame(id: &str, body: &[u8]) -> Vec<u8> {
        let mut frame = id.as_bytes().to_vec();
        frame.extend((body.len() as u32).to_be_bytes());
        frame.extend([0, 0]);
        frame.extend(body);
        frame
    }

    /// An ID3v2.4 tag. Frames stay under 128 bytes, where plain and sync-safe sizes agree.
    fn id3v2(frames: &[Vec<u8>]) -> Vec<u8> {
        let body = frames.concat();
        let mut tag = b"ID3\x04\0\0".to_vec();
        tag.extend([0, 0, (body.len() >> 7) as u8, (body.len() & 0x7f) as u8]);
        tag.extend(body);
        tag
    }

    fn metadata(name: &str, bytes: &[u8]) -> SourceMetadata {
        let path =
            std::env::temp_dir().join(format!("streamist-tags-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let tags = read(&path);
        std::fs::remove_file(&path).unwrap();
        tags.metadata
    }

    fn raw<'a>(metadata: &'a SourceMetadata, key: &str) -> Vec<&'a str> {
        metadata
            .raw_tags
            .iter()
            .filter(|tag| tag.key == key)
            .map(|tag| tag.value.as_str())
            .collect()
    }

    #[test]
    fn vorbis_comments_keep_repeated_values_and_line_breaks() {
        let tags = vorbis(&[
            "TITLE=Song",
            "ARTIST=First",
            "ARTIST=Second",
            "COMPOSER=Writer",
            "GENRE=Rock",
            "GENRE=Pop",
            "COMMENT=One\r\nTwo",
            "LYRICS=Line one\n\nLine two\n",
            "BPM=128.5",
            "TRACKNUMBER=3/12",
            "MOOD=Calm",
            "CUSTOM=Kept",
        ]);
        assert_eq!(tags.title.as_deref(), Some("Song"));
        assert_eq!(tags.artist.as_deref(), Some("First"));
        assert_eq!(tags.artists, ["First", "Second"]);
        assert_eq!(tags.composer.as_deref(), Some("Writer"));
        assert!(tags.composers.is_empty());
        assert_eq!(tags.genre.as_deref(), Some("Rock; Pop"));
        assert_eq!(tags.comment.as_deref(), Some("One\nTwo"));
        assert_eq!(tags.lyrics.as_deref(), Some("Line one\n\nLine two"));
        assert_eq!(tags.bpm, Some(128.5));
        assert_eq!(tags.track_number, Some(3));
        assert_eq!(raw(&tags, "ARTIST"), ["First", "Second"]);
        assert_eq!(raw(&tags, "TRACKNUMBER"), ["3/12"]);
        assert_eq!(raw(&tags, "CUSTOM"), ["Kept"]);
        assert!(tags.raw_tags.iter().all(|tag| tag.format == "vorbis"));
    }

    #[test]
    fn timed_lyrics_go_before_plain_ones() {
        let tags = vorbis(&[
            "LYRICS=Line one\nLine two",
            "SYNCEDLYRICS=[00:01.00]Line one\r\n[00:02.00]Line two",
        ]);
        assert_eq!(
            tags.lyrics.as_deref(),
            Some("[00:01.00]Line one\n[00:02.00]Line two")
        );

        let mut file = id3v2(&[
            frame("USLT", b"\x03eng\0Line one"),
            frame("TXXX", b"\x03SYNCEDLYRICS\0[00:01.00]Line one"),
        ]);
        file.extend(b"TTA1");
        let tags = metadata("synced.tta", &file);
        assert_eq!(tags.lyrics.as_deref(), Some("[00:01.00]Line one"));
    }

    #[test]
    fn id3v2_frames_with_several_values_are_read() {
        let mut file = id3v2(&[
            frame("TPE1", b"\x03First\0Second"),
            frame("TBPM", b"\x03120"),
            frame("TYER", b"\x032001"),
            frame("TDAT", b"\x030302"),
            frame("USLT", b"\x03eng\0Line one\nLine two"),
            frame("COMM", b"\x03eng\0A comment"),
            frame("COMM", b"\x03engiTunNORM\0 00000A"),
            frame("TXXX", b"\x03SONGWRITER\0Writer"),
            frame("UFID", b"http://musicbrainz.org\0abc-123"),
            frame("PRIV", b"owner\0\x01\x02"),
        ]);
        // A TTA file: its tags are read without a decoder.
        file.extend(b"TTA1");
        // ID3v1 holds shorter copies of the same names.
        let mut legacy = b"TAGOld title".to_vec();
        legacy.resize(33, 0);
        legacy.extend(b"Firs");
        legacy.resize(128, 0);
        file.extend(legacy);

        let tags = metadata("id3.tta", &file);
        assert_eq!(tags.artists, ["First", "Second"]);
        assert_eq!(tags.artist.as_deref(), Some("First"));
        assert_eq!(tags.title.as_deref(), Some("Old title"));
        assert_eq!(tags.bpm, Some(120.0));
        assert_eq!(tags.date.as_deref(), Some("2001"));
        assert_eq!(tags.lyrics.as_deref(), Some("Line one\nLine two"));
        assert_eq!(tags.comment.as_deref(), Some("A comment"));
        assert_eq!(tags.songwriter.as_deref(), Some("Writer"));
        assert_eq!(raw(&tags, "UFID"), ["abc-123"]);
        assert!(raw(&tags, "PRIV").is_empty());
        let custom = tags.raw_tags.iter().find(|tag| tag.key == "TXXX").unwrap();
        assert_eq!(custom.format, "id3v2");
        assert_eq!(custom.description.as_deref(), Some("SONGWRITER"));
        let lyrics = tags.raw_tags.iter().find(|tag| tag.key == "USLT").unwrap();
        assert_eq!(lyrics.language.as_deref(), Some("eng"));
    }

    #[test]
    fn raw_tags_stay_within_their_budget() {
        let long = format!("NOTES=a{}", "\u{3042}".repeat(MAX_VALUE_BYTES));
        let mut comments = vec![long.as_str()];
        let others: Vec<String> = (0..6)
            .map(|index| format!("LOG{index}={}", "x".repeat(MAX_VALUE_BYTES)))
            .collect();
        comments.extend(others.iter().map(String::as_str));
        comments.push("LAST=short");
        let tags = vorbis(&comments);
        // Cut between characters, never inside one.
        assert_eq!(raw(&tags, "NOTES")[0].len(), MAX_VALUE_BYTES);
        assert_eq!(raw(&tags, "LAST"), ["short"]);
        let total: usize = tags.raw_tags.iter().map(|tag| tag.value.len()).sum();
        assert!(total <= MAX_RAW_BYTES);
    }

    #[test]
    fn embedded_cue_is_extracted_from_vorbis_and_id3v2() {
        let cue =
            "TITLE \"Album\"\nFILE \"disc.wav\" WAVE\n  TRACK 01 AUDIO\n    INDEX 01 00:00:00\n";
        let comment = format!("CUESHEET={cue}");
        let mut block = 0_u32.to_le_bytes().to_vec();
        block.extend(1_u32.to_le_bytes());
        block.extend((comment.len() as u32).to_le_bytes());
        block.extend(comment.as_bytes());
        let mut builder = MetadataBuilder::new(VORBIS_COMMENT_METADATA_INFO);
        read_vorbis_comment(&mut BufReader::new(&block), &mut builder, &mut Vec::new()).unwrap();
        let tags = from_revisions(&[builder.build()], None);
        assert_eq!(tags.embedded_cue.as_deref(), Some(cue.as_bytes()));

        // ID3v2 TXXX with Latin-1 (0x00) encoding holding raw Shift_JIS bytes.
        let sjis_title = [0x93, 0xfa, 0x96, 0x7b]; // "日本" in Shift_JIS
        let mut txxx_body = vec![0x00];
        txxx_body.extend_from_slice(b"CUESHEET\0");
        txxx_body.extend_from_slice(b"TITLE \"");
        txxx_body.extend_from_slice(&sjis_title);
        txxx_body.extend_from_slice(b"\"\n");
        let mut file = id3v2(&[frame("TXXX", &txxx_body)]);
        file.extend(b"TTA1");
        let path = std::env::temp_dir().join(format!("streamist-cue-{}.tta", std::process::id()));
        std::fs::write(&path, &file).unwrap();
        let tags = read(&path);
        std::fs::remove_file(&path).unwrap();
        let extracted = tags.embedded_cue.expect("embedded cue");
        assert!(
            extracted.windows(4).any(|window| window == sjis_title),
            "extracted={extracted:02x?}"
        );
    }

    #[test]
    fn embedded_cue_recovers_raw_shift_jis_bytes_from_apev2() {
        let sjis = b"TITLE \"\x93\xfa\x96\x7b\"\n";
        let mut item = (sjis.len() as u32).to_le_bytes().to_vec();
        item.extend(0_u32.to_le_bytes()); // UTF-8 text flag
        item.extend_from_slice(b"CUESHEET\0");
        item.extend_from_slice(sjis);
        let tag_size = (item.len() + 32) as u32;
        let mut footer = b"APETAGEX".to_vec();
        footer.extend(2000_u32.to_le_bytes());
        footer.extend(tag_size.to_le_bytes());
        footer.extend(1_u32.to_le_bytes());
        footer.extend(0_u32.to_le_bytes());
        footer.extend([0u8; 8]);
        let mut file = b"TTA1".to_vec();
        file.extend(&item);
        file.extend(&footer);
        let path =
            std::env::temp_dir().join(format!("streamist-ape-cue-{}.tta", std::process::id()));
        std::fs::write(&path, &file).unwrap();
        let tags = read(&path);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(tags.embedded_cue.as_deref(), Some(sjis.as_slice()));
    }
}
