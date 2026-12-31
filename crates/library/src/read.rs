use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{
    Connection,
    types::{FromSql, FromSqlError, FromSqlResult, ValueRef},
};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::{
    ArtistCounts, Order, Result,
    album_order::{Album, By, sorted},
    artist_counts::ArtistCount,
    queries::*,
    request::{Besides, LIST_LENGTH},
    search,
    shuffle::shuffled_by_seed,
};

/// `PART_COLLECTION_TRACKS` of `packages/core`.
const COLLECTION_TRACKS: u32 = 300;

/// Listable entity types, ordered as they appear in search results.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Track,
    Album,
    Artist,
    Playlist,
}

impl Kind {
    #[must_use]
    pub fn named(name: &str) -> Option<Self> {
        [Self::Track, Self::Album, Self::Artist, Self::Playlist]
            .into_iter()
            .find(|kind| kind.name() == name)
    }

    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Track => "track",
            Self::Album => "album",
            Self::Artist => "artist",
            Self::Playlist => "playlist",
        }
    }
}

impl FromSql for Kind {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        Self::named(value.as_str()?).ok_or(FromSqlError::InvalidType)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub album: u32,
    pub artist: u32,
    pub playlist: u32,
    pub track: u32,
}

/// Total entity counts across the library, including tags.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LibraryCounts {
    #[serde(flatten)]
    pub kinds: Counts,
    pub tag: u32,
}

impl Counts {
    fn found(matches: &[search::Match]) -> Self {
        let mut counts = Self::default();
        for each in matches {
            *match each.kind {
                Kind::Track => &mut counts.track,
                Kind::Album => &mut counts.album,
                Kind::Artist => &mut counts.artist,
                Kind::Playlist => &mut counts.playlist,
            } += 1;
        }
        counts
    }

    fn of(self, kind: Kind) -> u32 {
        match kind {
            Kind::Track => self.track,
            Kind::Album => self.album,
            Kind::Artist => self.artist,
            Kind::Playlist => self.playlist,
        }
    }
}

/// Track and album counts keyed by collection ID for a response.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionCounts {
    pub track_counts: BTreeMap<String, u32>,
    pub credited_track_counts: BTreeMap<String, u32>,
    pub album_counts: BTreeMap<String, u32>,
}

/// `LibraryListRequest`
#[derive(Clone, Debug, Default)]
pub struct StretchRequest<'a> {
    pub kinds: &'a [Kind],
    pub query: Option<&'a str>,
    pub collection: Option<&'a str>,
    /// Lists in this order instead of the default one.
    pub order: Option<Order>,
    /// Shuffles all items of each kind by this text instead of sorting them.
    pub seed: Option<&'a str>,
    /// With `seed`, leaves out albums added at this time or later.
    pub before: Option<&'a str>,
    /// With `before`, also leaves out this many of the newest albums added before that time.
    pub skip_newest: u32,
    pub offset: u32,
    pub limit: u32,
}

/// `LibraryStretch` payload along with its referenced entities.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stretch {
    pub total: u32,
    pub counts: Counts,
    pub ids: Vec<String>,
    #[serde(flatten)]
    pub collections: CollectionCounts,
    pub entities: Vec<Box<RawValue>>,
}

/// `LibraryPart`, with its entities.
#[derive(Debug, Serialize)]
pub struct Part {
    pub entities: Vec<Box<RawValue>>,
    pub part: PartDescription,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartDescription {
    pub view: String,
    pub counts: LibraryCounts,
    #[serde(flatten)]
    pub collections: CollectionCounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tag_usage: Option<BTreeMap<String, TagUsage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<Searched>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lists: Option<Vec<Listed>>,
}

/// Initial page of IDs for a list in a view.
#[derive(Debug, Serialize)]
pub struct Listed {
    pub kinds: &'static [Kind],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<Order>,
    pub ids: Vec<String>,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct TagUsage {
    pub albums: u32,
    pub tracks: u32,
}

#[derive(Debug, Serialize)]
pub struct Searched {
    pub query: String,
    pub counts: Counts,
}

/// Filters `ids` to those present in the replica with the given entity type.
fn among(
    connection: &Connection,
    copy: i64,
    kind: &str,
    ids: &[impl Serialize],
) -> Result<Vec<String>> {
    let ids = serde_json::to_string(ids)?;
    Ok(ListIdsOfType {
        copy,
        ids: &ids,
        r#type: kind,
    }
    .run(connection)?)
}

/// Query reader for a single local library replica; accumulates referenced entities and computes their track counts.
pub struct Reader<'a> {
    connection: &'a Connection,
    copy: i64,
    ids: BTreeSet<String>,
    track_counts: BTreeMap<String, u32>,
    artist_counts: Option<&'a ArtistCounts>,
}

impl<'a> Reader<'a> {
    #[must_use]
    pub fn new(connection: &'a Connection, copy: i64) -> Self {
        Self {
            connection,
            copy,
            ids: BTreeSet::new(),
            track_counts: BTreeMap::new(),
            artist_counts: None,
        }
    }

    /// Attaches an `ArtistCounts` cache to reuse and store computed artist counts.
    #[must_use]
    pub fn keeping(mut self, artist_counts: &'a ArtistCounts) -> Self {
        self.artist_counts = Some(artist_counts);
        self
    }

    /// Adds albums or tracks along with their referenced artists and tags.
    fn add_named(&mut self, ids: &[String]) -> Result<()> {
        self.ids.extend(ids.iter().cloned());
        let named = ListNamed {
            copy: self.copy,
            ids: &serde_json::to_string(ids)?,
        }
        .run(self.connection)?;
        self.ids.extend(named);
        Ok(())
    }

    fn add_albums(&mut self, ids: &[String]) -> Result<()> {
        self.add_named(ids)?;
        for id in ids {
            let count = CountAlbumTracks {
                copy: self.copy,
                album: id,
            }
            .run(self.connection)?;
            self.track_counts.insert(id.clone(), count);
        }
        Ok(())
    }

    fn albums_of(&self, tracks: &[String]) -> Result<Vec<String>> {
        Ok(ListAlbumsOf {
            copy: self.copy,
            tracks: &serde_json::to_string(tracks)?,
        }
        .run(self.connection)?)
    }

    /// Adds tracks with their albums.
    fn add_tracks(&mut self, ids: &[String]) -> Result<()> {
        self.add_named(ids)?;
        self.add_named(&self.albums_of(ids)?)
    }

    fn add_artists(&mut self, ids: &[String]) {
        self.ids.extend(ids.iter().cloned());
    }

    fn add_playlists(&mut self, ids: &[String]) -> Result<()> {
        self.ids.extend(ids.iter().cloned());
        for id in ids {
            let count = CountPlaylistTracks {
                copy: self.copy,
                playlist: id,
            }
            .run(self.connection)?;
            self.track_counts.insert(id.clone(), count);
        }
        Ok(())
    }

    fn count_type(&self, name: &str) -> rusqlite::Result<u32> {
        CountType {
            copy: self.copy,
            r#type: name,
        }
        .run(self.connection)
    }

    fn count_artist(&self, id: &str) -> Result<ArtistCount> {
        let (copy, artist) = (self.copy, id);
        let tracks = CountArtistTracks { copy, artist }.run(self.connection)?;
        let count = ArtistCount {
            performed: tracks.performed,
            credited: tracks.credited,
            albums: CountArtistAlbums { copy, artist }.run(self.connection)?,
        };
        if let Some(kept) = self.artist_counts {
            kept.put(self.copy, id, count);
        }
        Ok(count)
    }

    /// Computes track and album counts for included collections, including non-performing credits for artists.
    fn collection_counts(&self) -> Result<CollectionCounts> {
        let ids: Vec<&String> = self.ids.iter().collect();
        let mut counts = CollectionCounts {
            track_counts: self.track_counts.clone(),
            ..CollectionCounts::default()
        };
        if let Some(kept) = self.artist_counts {
            kept.refresh(self.connection)?;
        }
        for id in among(self.connection, self.copy, "artist", &ids)? {
            let kept = self.artist_counts.and_then(|kept| kept.get(self.copy, &id));
            let count = match kept {
                Some(count) => count,
                None => self.count_artist(&id)?,
            };
            counts.track_counts.insert(id.clone(), count.performed);
            counts
                .credited_track_counts
                .insert(id.clone(), count.credited);
            counts.album_counts.insert(id, count.albums);
        }
        Ok(counts)
    }

    pub fn counts(&self) -> Result<Counts> {
        let count = |kind: Kind| self.count_type(kind.name());
        Ok(Counts {
            album: count(Kind::Album)?,
            artist: count(Kind::Artist)?,
            playlist: count(Kind::Playlist)?,
            track: count(Kind::Track)?,
        })
    }

    /// Returns items of `kind` in `order`, or in its default order if it does not have that one.
    fn first(
        &self,
        kind: Kind,
        order: Option<Order>,
        limit: u32,
        offset: u32,
    ) -> Result<Vec<String>> {
        let (by, reversed) = Order::of(kind, order);
        if let By::Album(order) = by {
            let albums = ListAlbumsToSort { copy: self.copy }
                .run(self.connection)?
                .into_iter()
                .map(|row| Album {
                    id: row.id,
                    title: row.title,
                    artist: row.artist,
                    released: row.released,
                    created: row.created,
                })
                .collect();
            return Ok(sorted(albums, order, reversed)
                .into_iter()
                .skip(offset as usize)
                .take(limit as usize)
                .collect());
        }
        if !reversed {
            return self.read_in_order(kind, by, limit, offset);
        }
        // Read from the end of the list, and turn that around.
        let end = self.counts()?.of(kind).saturating_sub(offset);
        let start = end.saturating_sub(limit);
        let mut ids = self.read_in_order(kind, by, end - start, start)?;
        ids.reverse();
        Ok(ids)
    }

    fn read_in_order(&self, kind: Kind, by: By, limit: u32, offset: u32) -> Result<Vec<String>> {
        let (copy, limit, offset) = (self.copy, limit.into(), offset.into());
        let r#type = kind.name();
        Ok(match kind {
            _ if by == By::Recent => ListRecent {
                copy,
                r#type,
                limit,
                offset,
            }
            .run(self.connection),
            Kind::Album => ListAlbums {
                copy,
                limit,
                offset,
            }
            .run(self.connection),
            Kind::Artist | Kind::Playlist => ListByName {
                copy,
                r#type,
                limit,
                offset,
            }
            .run(self.connection),
            Kind::Track => ListTracks {
                copy,
                limit,
                offset,
            }
            .run(self.connection),
        }?)
    }

    fn kind_of(&self, id: &str) -> Result<Option<Kind>> {
        let kind = GetType {
            copy: self.copy,
            id,
        }
        .run(self.connection)?;
        Ok(kind.and_then(|kind| Kind::named(&kind)))
    }

    /// Returns paginated track IDs for an album, artist, or playlist in display order.
    pub fn collection_tracks(&self, id: &str, limit: u32, offset: u32) -> Result<Vec<String>> {
        let (copy, limit, offset) = (self.copy, limit.into(), offset.into());
        Ok(match self.kind_of(id)? {
            Some(Kind::Album) => ListAlbumTracks {
                copy,
                album: id,
                limit,
                offset,
            }
            .run(self.connection)?,
            Some(Kind::Artist) => ListArtistTracks {
                copy,
                artist: id,
                limit,
                offset,
            }
            .run(self.connection)?,
            Some(Kind::Playlist) => ListPlaylistTracks {
                copy,
                playlist: id,
                limit,
                offset,
            }
            .run(self.connection)?,
            Some(Kind::Track) | None => Vec::new(),
        })
    }

    /// Returns track IDs for the library (or performed by `artist`) created at or before `started_at`,
    /// matching `contextTrackIds`.
    pub fn context_tracks(&self, artist: Option<&str>, started_at: &str) -> Result<Vec<String>> {
        let copy = self.copy;
        Ok(match artist {
            Some(artist) => ListPerformedTracks {
                copy,
                artist,
                started_at,
            }
            .run(self.connection),
            None => ListContextTracks { copy, started_at }.run(self.connection),
        }?)
    }

    /// Returns matching track IDs for a search query, ordered by relevance.
    pub fn found_tracks(&self, query: &str, limit: usize) -> Result<Vec<String>> {
        let matches = search::search(self.connection, self.copy, query)?;
        Ok(matches
            .into_iter()
            .filter(|each| each.kind == Kind::Track)
            .take(limit)
            .map(|each| each.id)
            .collect())
    }

    /// Reads entities by ID along with their related entities, matching `entitiesWithNames`, `entitiesWithContents`,
    /// and `entitiesAround`.
    pub fn asked(mut self, ids: &[String], besides: Besides) -> Result<Vec<Box<RawValue>>> {
        let list = serde_json::to_string(ids)?;
        self.ids.extend(ids.iter().cloned());
        match besides {
            Besides::Nothing => {}
            Besides::Names => {
                self.add_names(ids)?;
            }
            Besides::Around => {
                self.add_names(ids)?;
                let playlists = ListPlaylistsWith {
                    copy: self.copy,
                    tracks: &list,
                }
                .run(self.connection)?;
                self.ids.extend(playlists);
            }
            Besides::Contents => {
                let contents = ListContents {
                    copy: self.copy,
                    ids: &list,
                }
                .run(self.connection)?;
                self.ids.extend(contents);
            }
        }
        self.entities()
    }

    /// Reads entities by ID along with any entities that belong to, credit, or include the referenced IDs.
    pub fn referring(mut self, ids: &[String], referred: &[String]) -> Result<Vec<Box<RawValue>>> {
        self.ids.extend(ids.iter().cloned());
        let found = ListReferring {
            copy: self.copy,
            ids: &serde_json::to_string(referred)?,
        }
        .run(self.connection)?;
        self.ids.extend(found);
        self.entities()
    }

    fn add_names(&mut self, ids: &[String]) -> Result<()> {
        self.add_tracks(&among(self.connection, self.copy, "track", ids)?)?;
        self.add_named(&among(self.connection, self.copy, "album", ids)?)
    }

    /// Builds the initial data payload for a library view, matching `libraryPart`.
    pub fn part(mut self, view: &str, query: &str, order: Option<Order>) -> Result<Part> {
        let mut tag_usage = None;
        let mut searched = None;
        let mut lists = None;
        match view {
            "home" => {
                self.add_albums(&self.first(Kind::Album, None, 16, 0)?)?;
                self.add_tracks(&self.first(Kind::Track, None, 5, 0)?)?;
            }
            "albums" => {
                let ids = self.first(Kind::Album, order, LIST_LENGTH, 0)?;
                self.add_albums(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Album],
                    order,
                    ids,
                }]);
            }
            "artists" => {
                let ids = self.first(Kind::Artist, None, LIST_LENGTH, 0)?;
                self.add_artists(&ids);
                lists = Some(vec![Listed {
                    kinds: &[Kind::Artist],
                    order: None,
                    ids,
                }]);
            }
            "playlists" => {
                let ids = self.first(Kind::Playlist, order, LIST_LENGTH, 0)?;
                self.add_playlists(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Playlist],
                    order,
                    ids,
                }]);
            }
            "tracks" => {
                let ids = self.first(Kind::Track, None, LIST_LENGTH, 0)?;
                self.add_tracks(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Track],
                    order: None,
                    ids,
                }]);
            }
            "settings" => {
                tag_usage = Some(self.add_tags()?);
            }
            "search" => {
                let (found, begun) = self.add_search(query)?;
                searched = Some(found);
                lists = Some(begun);
            }
            _ => {
                if let Some(id) = view.strip_prefix("collection:") {
                    self.add_collection(id)?;
                }
            }
        }
        Ok(Part {
            entities: self.listed(view.strip_prefix("collection:"))?,
            part: PartDescription {
                view: view.to_owned(),
                counts: LibraryCounts {
                    kinds: self.counts()?,
                    tag: self.count_type("tag")?,
                },
                collections: self.collection_counts()?,
                tag_usage,
                search: searched,
                lists,
            },
        })
    }

    fn add_tags(&mut self) -> Result<BTreeMap<String, TagUsage>> {
        let copy = self.copy;
        let mut usage: BTreeMap<String, TagUsage> = ListTags { copy }
            .run(self.connection)?
            .into_iter()
            .map(|id| (id, TagUsage::default()))
            .collect();
        for row in (CountTagUsage { copy }).run(self.connection)? {
            if let Some(usage) = usage.get_mut(&row.tag) {
                match row.r#type {
                    Kind::Album => usage.albums = row.items,
                    Kind::Track => usage.tracks = row.items,
                    Kind::Artist | Kind::Playlist => {}
                }
            }
        }
        self.ids.extend(usage.keys().cloned());
        Ok(usage)
    }

    fn add_search(&mut self, query: &str) -> Result<(Searched, Vec<Listed>)> {
        let matches = search::search(self.connection, self.copy, query)?;
        // Albums, artists, and playlists share a single result limit.
        let begin = |tracks: bool| -> Vec<&search::Match> {
            matches
                .iter()
                .filter(|each| (each.kind == Kind::Track) == tracks)
                .take(LIST_LENGTH as usize)
                .collect()
        };
        let of = |kind: Kind| -> Vec<String> {
            begin(kind == Kind::Track)
                .into_iter()
                .filter(|each| each.kind == kind)
                .map(|each| each.id.clone())
                .collect()
        };
        let ids = |tracks: bool| begin(tracks).iter().map(|each| each.id.clone()).collect();
        self.add_tracks(&of(Kind::Track))?;
        self.add_albums(&of(Kind::Album))?;
        self.add_artists(&of(Kind::Artist));
        self.add_playlists(&of(Kind::Playlist))?;
        Ok((
            Searched {
                query: query.to_owned(),
                counts: Counts::found(&matches),
            },
            vec![
                Listed {
                    kinds: &[Kind::Album, Kind::Artist, Kind::Playlist],
                    order: None,
                    ids: ids(false),
                },
                Listed {
                    kinds: &[Kind::Track],
                    order: None,
                    ids: ids(true),
                },
            ],
        ))
    }

    fn add_collection(&mut self, id: &str) -> Result<()> {
        let Some(kind) = self.kind_of(id)? else {
            return Ok(());
        };
        let own = [id.to_owned()];
        let tracks = self.collection_tracks(id, COLLECTION_TRACKS, 0)?;
        match kind {
            Kind::Track => {
                return Ok(());
            }
            Kind::Album => {
                self.add_albums(&own)?;
            }
            Kind::Playlist => {
                self.add_playlists(&own)?;
            }
            Kind::Artist => {
                self.add_artists(&own);
                let mut albums = ListArtistAlbums {
                    copy: self.copy,
                    artist: id,
                }
                .run(self.connection)?;
                albums.extend(self.albums_of(&tracks)?);
                self.add_albums(&albums)?;
            }
        }
        self.add_tracks(&tracks)?;
        // Its images and attachments.
        let contained = ListAttached {
            copy: self.copy,
            owner: id,
        }
        .run(self.connection)?;
        self.ids.extend(contained);
        Ok(())
    }

    /// Reads a page/slice of a list along with its referenced entities, matching `libraryStretch`.
    pub fn stretch(mut self, request: &StretchRequest<'_>) -> Result<Stretch> {
        let (offset, limit) = (request.offset, request.limit);
        let mut items: Vec<(Kind, String)> = Vec::new();
        let counts;
        let mut total = None;
        if let Some(collection) = request.collection {
            let ids = self.collection_tracks(collection, u32::MAX, 0)?;
            counts = Counts {
                track: ids.len() as u32,
                ..Counts::default()
            };
            items.extend(
                ids.into_iter()
                    .skip(offset as usize)
                    .take(limit as usize)
                    .map(|id| (Kind::Track, id)),
            );
        } else if let Some(query) = request.query {
            let matches = search::search(self.connection, self.copy, query)?;
            counts = Counts::found(&matches);
            // Sort by match rank first, then by entity type in the requested order.
            let mut wanted: Vec<_> = matches
                .into_iter()
                .filter_map(|each| {
                    let place = request.kinds.iter().position(|&kind| kind == each.kind)?;
                    Some(((each.rank, place), each))
                })
                .collect();
            wanted.sort_by_key(|&(order, _)| order);
            items.extend(
                wanted
                    .into_iter()
                    .skip(offset as usize)
                    .take(limit as usize)
                    .map(|(_, each)| (each.kind, each.id)),
            );
        } else {
            counts = self.counts()?;
            let mut passed = 0;
            for &kind in request.kinds {
                let shuffled = match request.seed {
                    Some(seed) => {
                        let ids = match request.before {
                            Some(before) if kind == Kind::Album => ListAlbumsBefore {
                                copy: self.copy,
                                before,
                                offset: request.skip_newest.into(),
                            }
                            .run(self.connection)?,
                            _ => self.first(kind, None, counts.of(kind), 0)?,
                        };
                        Some(shuffled_by_seed(ids, seed))
                    }
                    None => None,
                };
                let length = shuffled
                    .as_ref()
                    .map_or(counts.of(kind), |ids| ids.len() as u32);
                let skipped = offset.saturating_sub(passed);
                let room = limit - items.len() as u32;
                if room > 0 && skipped < length {
                    let ids = match shuffled {
                        Some(ids) => ids
                            .into_iter()
                            .skip(skipped as usize)
                            .take(room as usize)
                            .collect(),
                        None => self.first(kind, request.order, room, skipped)?,
                    };
                    items.extend(ids.into_iter().map(|id| (kind, id)));
                }
                passed += length;
            }
            total = Some(passed);
        }
        let of = |kind: Kind| -> Vec<String> {
            items
                .iter()
                .filter(|(each, _)| *each == kind)
                .map(|(_, id)| id.clone())
                .collect()
        };
        self.add_tracks(&of(Kind::Track))?;
        self.add_albums(&of(Kind::Album))?;
        self.add_artists(&of(Kind::Artist));
        self.add_playlists(&of(Kind::Playlist))?;
        Ok(Stretch {
            total: total.unwrap_or_else(|| request.kinds.iter().map(|&kind| counts.of(kind)).sum()),
            counts,
            entities: self.listed(None)?,
            collections: self.collection_counts()?,
            ids: items.into_iter().map(|(_, id)| id).collect(),
        })
    }

    fn entities(&self) -> Result<Vec<Box<RawValue>>> {
        let copy = self.copy;
        self.read(|id| GetEntity { copy, id }.run(self.connection))
    }

    /// Same as `entities()`, but omits playlist entries except for the currently viewed playlist.
    fn listed(&self, shown: Option<&str>) -> Result<Vec<Box<RawValue>>> {
        let copy = self.copy;
        let shown = shown.unwrap_or_default();
        self.read(|id| GetListedEntity { copy, id, shown }.run(self.connection))
    }

    fn read(
        &self,
        value: impl Fn(&str) -> rusqlite::Result<Option<String>>,
    ) -> Result<Vec<Box<RawValue>>> {
        let mut entities = Vec::with_capacity(self.ids.len());
        for id in &self.ids {
            if let Some(value) = value(id)? {
                entities.push(RawValue::from_string(value)?);
            }
        }
        Ok(entities)
    }
}
