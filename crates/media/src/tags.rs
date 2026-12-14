//! Source tags and embedded artwork, read with symphonia's container and metadata readers.
//!
//! Formats symphonia cannot demux (APE, TAK, TTA, WavPack) carry APEv2 or ID3 tags, which are
//! read with the standalone metadata readers at the positions those formats use.

use std::{collections::HashMap, fs::File, io::SeekFrom, path::Path};

use symphonia::core::{
    formats::{FormatOptions, FormatReader, probe::Hint},
    io::MediaSourceStream,
    meta::{
        MetadataOptions, MetadataReader, MetadataRevision, StandardTag, StandardVisualKey, Tag,
        Visual,
    },
};
use symphonia_metadata::{ape::ApeReader, id3v1::Id3v1Reader, id3v2::Id3v2Reader};

use super::audio::Container;
use crate::contract::SourceMetadata;

pub struct Artwork {
    pub data: Vec<u8>,
    pub media_type: Option<String>,
}

pub struct SourceTags {
    pub metadata: SourceMetadata,
    pub artwork: Option<Artwork>,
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
    from_revisions(&revisions)
}

/// Reuse the demuxer that will decode the first range, including its metadata probe.
pub(crate) fn read_open(path: &Path, format: Option<&mut dyn FormatReader>) -> SourceTags {
    let revisions = match format {
        Some(format) => revisions_from_format(format),
        None => raw_revisions(path),
    };
    from_revisions(&revisions)
}

fn from_revisions(revisions: &[MetadataRevision]) -> SourceTags {
    let mut fields = Fields::default();
    let mut visuals = Vec::new();
    for revision in revisions {
        let containers = std::iter::once(&revision.media)
            .chain(revision.per_track.iter().map(|track| &track.metadata));
        for container in containers {
            for tag in &container.tags {
                fields.add(tag);
            }
            visuals.extend(container.visuals.iter());
        }
    }
    SourceTags {
        metadata: fields.finish(),
        artwork: preferred_artwork(&visuals),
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
    standard: HashMap<&'static str, String>,
    raw: HashMap<&'static str, String>,
}

impl Fields {
    fn add(&mut self, tag: &Tag) {
        if let Some(standard) = &tag.std {
            let (field, value) = match standard {
                StandardTag::TrackTitle(value) => ("title", value.to_string()),
                StandardTag::Album(value) => ("album", value.to_string()),
                StandardTag::Artist(value) => ("artist", value.to_string()),
                StandardTag::AlbumArtist(value) => ("album_artist", value.to_string()),
                StandardTag::TrackNumber(value) => ("track", value.to_string()),
                StandardTag::DiscNumber(value) => ("disc", value.to_string()),
                StandardTag::Genre(value) => ("genre", value.to_string()),
                StandardTag::RecordingDate(value) | StandardTag::ReleaseDate(value) => {
                    ("date", value.to_string())
                }
                StandardTag::RecordingYear(value) | StandardTag::ReleaseYear(value) => {
                    ("year", value.to_string())
                }
                StandardTag::Comment(value) => ("comment", value.to_string()),
                StandardTag::Description(value) => ("description", value.to_string()),
                StandardTag::IdentIsrc(value) => ("isrc", value.to_string()),
                StandardTag::Composer(value) => ("composer", value.to_string()),
                StandardTag::Lyricist(value) => ("lyricist", value.to_string()),
                StandardTag::Writer(value) => ("writer", value.to_string()),
                _ => return,
            };
            if let Some(value) = normalize_value(&value) {
                self.standard.insert(field, value);
            }
            return;
        }
        let key = normalize_key(&tag.raw.key);
        let field = match key.as_str() {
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
            _ => return,
        };
        if let Some(value) = normalize_value(&tag.raw.value.to_string()) {
            self.raw.insert(field, value);
        }
    }

    fn get(&self, fields: &[&str]) -> Option<String> {
        fields
            .iter()
            .find_map(|field| self.standard.get(field).or_else(|| self.raw.get(field)))
            .cloned()
    }

    fn position(&self, field: &str) -> Option<u16> {
        self.get(&[field])?.split('/').next()?.trim().parse().ok()
    }

    fn finish(self) -> SourceMetadata {
        SourceMetadata {
            title: self.get(&["title"]),
            album: self.get(&["album"]),
            artist: self.get(&["artist"]),
            album_artist: self.get(&["album_artist"]),
            track_number: self.position("track"),
            disc_number: self.position("disc"),
            genre: self.get(&["genre"]),
            date: self.get(&["date", "year"]),
            comment: self.get(&["comment", "description"]),
            isrc: self.get(&["isrc"]),
            songwriter: self.get(&["songwriter", "writer"]),
            composer: self.get(&["composer"]),
            lyricist: self.get(&["lyricist"]),
        }
    }
}

fn normalize_key(key: &str) -> String {
    key.chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect()
}

fn normalize_value(value: &str) -> Option<String> {
    let normalized = value.split_whitespace().collect::<Vec<_>>().join(" ");
    (!normalized.is_empty()).then_some(normalized)
}

/// The front cover if one is marked, otherwise the first picture.
fn preferred_artwork(visuals: &[&Visual]) -> Option<Artwork> {
    let visual = visuals
        .iter()
        .find(|visual| visual.usage == Some(StandardVisualKey::FrontCover))
        .or_else(|| visuals.first())?;
    (!visual.data.is_empty()).then(|| Artwork {
        data: visual.data.to_vec(),
        media_type: visual.media_type.clone(),
    })
}
