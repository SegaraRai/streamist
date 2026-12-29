use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{
    Connection, OptionalExtension, ToSql, params,
    types::{FromSql, FromSqlError, FromSqlResult, ValueRef},
};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::{
    ArtistCounts, Result,
    artist_counts::ArtistCount,
    request::{Besides, LIST_LENGTH},
    search,
};

/// `PART_COLLECTION_TRACKS` of `packages/core`.
const COLLECTION_TRACKS: u32 = 300;

/// What has lists, in the order in which results show them.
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

/// The counts of a whole library, which has tags as well.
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

/// How many tracks and albums the collections of an answer have, by ID.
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
    /// Whether what changed last goes first.
    pub recent: bool,
    pub offset: u32,
    pub limit: u32,
}

/// `LibraryStretch`, with the entities that it names.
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

/// How a list of the page begins.
#[derive(Debug, Serialize)]
pub struct Listed {
    pub kinds: &'static [Kind],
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

/// Returns which of these IDs the copy has as entities of a type.
fn among(
    connection: &Connection,
    copy: i64,
    kind: &str,
    ids: &[impl Serialize],
) -> Result<Vec<String>> {
    Reader::new(connection, copy).list(
        "SELECT DISTINCT entity.id FROM json_each(?2) AS asked
         CROSS JOIN entity ON entity.copy = ?1 AND entity.id = asked.value
         CROSS JOIN item ON item.n = entity.n WHERE item.type = ?3",
        params![copy, serde_json::to_string(ids)?, kind],
    )
}

/// Reads one copy of a library. It collects the entities to answer with, and counts their tracks.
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

    /// Uses what was counted for artists before, and keeps what is counted now.
    #[must_use]
    pub fn keeping(mut self, artist_counts: &'a ArtistCounts) -> Self {
        self.artist_counts = Some(artist_counts);
        self
    }

    fn list(&self, sql: &str, parameters: &[&dyn ToSql]) -> Result<Vec<String>> {
        let mut statement = self.connection.prepare_cached(sql)?;
        let ids = statement.query_map(parameters, |row| row.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    }

    /// Adds albums or tracks with the artists and tags they name.
    fn add_named(&mut self, ids: &[String]) -> Result<()> {
        self.ids.extend(ids.iter().cloned());
        let named = self.list(
            "SELECT credit.artist FROM json_each(?2) AS asked CROSS JOIN item ON item.n =
               (SELECT n FROM entity WHERE copy = ?1 AND id = asked.value)
             CROSS JOIN credit ON credit.owner = item.n
             UNION
             SELECT tagged.tag FROM json_each(?2) AS asked CROSS JOIN tagged ON tagged.owner =
               (SELECT n FROM entity WHERE copy = ?1 AND id = asked.value)",
            params![self.copy, serde_json::to_string(ids)?],
        )?;
        self.ids.extend(named);
        Ok(())
    }

    fn count(&self, sql: &str, ids: &[String], counts: &mut BTreeMap<String, u32>) -> Result<()> {
        let mut statement = self.connection.prepare_cached(sql)?;
        for id in ids {
            let count = statement.query_row(params![self.copy, id], |row| row.get(0))?;
            counts.insert(id.clone(), count);
        }
        Ok(())
    }

    fn add_albums(&mut self, ids: &[String]) -> Result<()> {
        self.add_named(ids)?;
        let mut counts = std::mem::take(&mut self.track_counts);
        self.count(
            "SELECT COUNT(*) FROM item WHERE copy = ?1 AND type = 'track' AND owner = ?2",
            ids,
            &mut counts,
        )?;
        self.track_counts = counts;
        Ok(())
    }

    fn albums_of(&self, tracks: &[String]) -> Result<Vec<String>> {
        self.list(
            "SELECT DISTINCT item.owner FROM json_each(?2) AS asked
             CROSS JOIN entity ON entity.copy = ?1 AND entity.id = asked.value
             CROSS JOIN item ON item.n = entity.n WHERE item.owner IS NOT NULL",
            params![self.copy, serde_json::to_string(tracks)?],
        )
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
        let mut counts = std::mem::take(&mut self.track_counts);
        self.count(
            "SELECT COUNT(*) FROM entry
             CROSS JOIN entity ON entity.copy = ?1 AND entity.id = entry.track
             WHERE entry.playlist = (SELECT n FROM entity WHERE copy = ?1 AND id = ?2)",
            ids,
            &mut counts,
        )?;
        self.track_counts = counts;
        Ok(())
    }

    fn count_type(&self, name: &str) -> rusqlite::Result<u32> {
        self.connection
            .prepare_cached("SELECT COUNT(*) FROM item WHERE copy = ?1 AND type = ?2")?
            .query_row(params![self.copy, name], |row| row.get(0))
    }

    fn count_artist(&self, id: &str) -> Result<ArtistCount> {
        // An artist credits a work once in this table, but a track also through its album.
        let mut statement = self.connection.prepare_cached(
            "SELECT COUNT(*) FILTER (WHERE performs), COUNT(*) FROM (
               SELECT MAX(performs) AS performs FROM (
                 SELECT item.n AS n, credit.performs AS performs
                 FROM credit CROSS JOIN item ON item.n = credit.owner
                 WHERE credit.copy = ?1 AND credit.artist = ?2 AND item.type = 'track'
                 UNION ALL
                 SELECT track.n, credit.performs
                 FROM credit CROSS JOIN item AS album ON album.n = credit.owner
                 CROSS JOIN item AS track
                   ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
                 WHERE credit.copy = ?1 AND credit.artist = ?2 AND album.type = 'album'
               ) GROUP BY n
             )",
        )?;
        let mut albums = self.connection.prepare_cached(
            "SELECT COUNT(*) FROM credit CROSS JOIN item ON item.n = credit.owner
             WHERE credit.copy = ?1 AND credit.artist = ?2 AND credit.performs
               AND item.type = 'album'",
        )?;
        let (performed, credited) =
            statement.query_row(params![self.copy, id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let count = ArtistCount {
            performed,
            credited,
            albums: albums.query_row(params![self.copy, id], |row| row.get(0))?,
        };
        if let Some(kept) = self.artist_counts {
            kept.put(self.copy, id, count);
        }
        Ok(count)
    }

    /// Counts the tracks and albums of what is included; artists also where they are only named.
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

    fn first(&self, kind: Kind, recent: bool, limit: u32, offset: u32) -> Result<Vec<String>> {
        let order = match kind {
            _ if recent => "updated DESC, id DESC",
            Kind::Album => "created DESC, id DESC",
            // The condition has the index for named items used.
            Kind::Artist | Kind::Playlist => "sort_key, id",
            Kind::Track => "owner, disc, number, id",
        };
        let has = match kind {
            _ if recent => "TRUE",
            Kind::Album => "TRUE",
            Kind::Artist | Kind::Playlist => "sort_key IS NOT NULL",
            Kind::Track => "owner IS NOT NULL",
        };
        self.list(
            &format!(
                "SELECT id FROM item WHERE copy = ?1 AND type = ?2 AND {has}
                 ORDER BY {order} LIMIT ?3 OFFSET ?4"
            ),
            params![self.copy, kind.name(), limit, offset],
        )
    }

    fn kind_of(&self, id: &str) -> Result<Option<Kind>> {
        let kind: Option<String> = self
            .connection
            .prepare_cached(
                "SELECT item.type FROM entity CROSS JOIN item ON item.n = entity.n
                 WHERE entity.copy = ?1 AND entity.id = ?2",
            )?
            .query_row(params![self.copy, id], |row| row.get(0))
            .optional()?;
        Ok(kind.and_then(|kind| Kind::column_result(ValueRef::Text(kind.as_bytes())).ok()))
    }

    /// The tracks that the page of an album, artist or playlist shows, in its order.
    pub fn collection_tracks(&self, id: &str, limit: u32, offset: u32) -> Result<Vec<String>> {
        let from = match self.kind_of(id)? {
            Some(Kind::Album) => {
                "item WHERE copy = ?1 AND type = 'track' AND owner = ?2
                 ORDER BY owner, disc, number, id"
            }
            Some(Kind::Artist) => {
                "item WHERE item.n IN (
                   SELECT owner FROM credit WHERE copy = ?1 AND artist = ?2
                   UNION ALL
                   SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
                   CROSS JOIN item AS track
                     ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
                   WHERE credit.copy = ?1 AND credit.artist = ?2 AND album.type = 'album'
                 ) AND item.type = 'track' ORDER BY owner, disc, number, id"
            }
            Some(Kind::Playlist) => {
                "entry CROSS JOIN entity ON entity.copy = ?1 AND entity.id = entry.track
                 CROSS JOIN item ON item.n = entity.n
                 WHERE entry.playlist = (SELECT n FROM entity WHERE copy = ?1 AND id = ?2)
                 ORDER BY entry.position"
            }
            _ => return Ok(Vec::new()),
        };
        self.list(
            &format!("SELECT item.id FROM {from} LIMIT ?3 OFFSET ?4"),
            params![self.copy, id, limit, offset],
        )
    }

    /// The tracks of the library, or those an artist performs, that were there at `started_at`, as
    /// `contextTrackIds`.
    pub fn context_tracks(&self, artist: Option<&str>, started_at: &str) -> Result<Vec<String>> {
        let performed = if artist.is_some() {
            "item.n IN (
               SELECT owner FROM credit WHERE copy = ?1 AND artist = ?3 AND performs
               UNION ALL
               SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
               CROSS JOIN item AS track
                 ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
               WHERE credit.copy = ?1 AND credit.artist = ?3 AND credit.performs
                 AND album.type = 'album'
             )"
        } else {
            // Names the parameter all the same.
            "?3 IS NULL"
        };
        self.list(
            &format!(
                "SELECT id FROM item WHERE copy = ?1 AND type = 'track' AND owner IS NOT NULL
                   AND {performed} AND unixepoch(created, 'subsec') <= unixepoch(?2, 'subsec')
                 ORDER BY owner, disc, number, id"
            ),
            params![self.copy, started_at, artist],
        )
    }

    /// The tracks that a search finds, the best first.
    pub fn found_tracks(&self, query: &str, limit: usize) -> Result<Vec<String>> {
        let matches = search::search(self.connection, self.copy, query)?;
        Ok(matches
            .into_iter()
            .filter(|each| each.kind == Kind::Track)
            .take(limit)
            .map(|each| each.id)
            .collect())
    }

    /// Reads entities by ID with what goes with them, as `entitiesWithNames`, `entitiesWithContents`
    /// and `entitiesAround` do.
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
                let playlists = self.list(
                    "SELECT DISTINCT item.id FROM json_each(?2) AS asked
                     CROSS JOIN entry ON entry.track = asked.value
                     CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = ?1",
                    params![self.copy, list],
                )?;
                self.ids.extend(playlists);
            }
            Besides::Contents => {
                let contents = self.list(CONTENTS, params![self.copy, list])?;
                self.ids.extend(contents);
            }
        }
        self.entities()
    }

    /// Reads entities, with those that belong to, carry or list some that are referred to.
    pub fn referring(mut self, ids: &[String], referred: &[String]) -> Result<Vec<Box<RawValue>>> {
        self.ids.extend(ids.iter().cloned());
        let found = self.list(
            REFERRING,
            params![self.copy, serde_json::to_string(referred)?],
        )?;
        self.ids.extend(found);
        self.entities()
    }

    fn add_names(&mut self, ids: &[String]) -> Result<()> {
        self.add_tracks(&among(self.connection, self.copy, "track", ids)?)?;
        self.add_named(&among(self.connection, self.copy, "album", ids)?)
    }

    /// Reads what the page of a view shows, as `libraryPart` does.
    pub fn part(mut self, view: &str, query: &str) -> Result<Part> {
        let mut tag_usage = None;
        let mut searched = None;
        let mut lists = None;
        match view {
            "home" => {
                self.add_albums(&self.first(Kind::Album, false, 16, 0)?)?;
                self.add_tracks(&self.first(Kind::Track, false, 5, 0)?)?;
            }
            "albums" => {
                let ids = self.first(Kind::Album, false, LIST_LENGTH, 0)?;
                self.add_albums(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Album],
                    ids,
                }]);
            }
            "artists" => {
                let ids = self.first(Kind::Artist, false, LIST_LENGTH, 0)?;
                self.add_artists(&ids);
                lists = Some(vec![Listed {
                    kinds: &[Kind::Artist],
                    ids,
                }]);
            }
            "playlists" => {
                let ids = self.first(Kind::Playlist, false, LIST_LENGTH, 0)?;
                self.add_playlists(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Playlist],
                    ids,
                }]);
            }
            "tracks" => {
                let ids = self.first(Kind::Track, false, LIST_LENGTH, 0)?;
                self.add_tracks(&ids)?;
                lists = Some(vec![Listed {
                    kinds: &[Kind::Track],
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
        let mut usage: BTreeMap<String, TagUsage> = self
            .list(
                "SELECT id FROM item WHERE copy = ?1 AND type = 'tag'",
                params![self.copy],
            )?
            .into_iter()
            .map(|id| (id, TagUsage::default()))
            .collect();
        let mut statement = self.connection.prepare_cached(
            "SELECT tagged.tag, item.type, COUNT(*) FROM tagged
             CROSS JOIN item ON item.n = tagged.owner WHERE tagged.copy = ?1 GROUP BY 1, 2",
        )?;
        let mut rows = statement.query([self.copy])?;
        while let Some(row) = rows.next()? {
            let tag: String = row.get(0)?;
            if let Some(usage) = usage.get_mut(&tag) {
                let count = row.get(2)?;
                match row.get(1)? {
                    Kind::Album => usage.albums = count,
                    Kind::Track => usage.tracks = count,
                    Kind::Artist | Kind::Playlist => {}
                }
            }
        }
        self.ids.extend(usage.keys().cloned());
        Ok(usage)
    }

    fn add_search(&mut self, query: &str) -> Result<(Searched, Vec<Listed>)> {
        let matches = search::search(self.connection, self.copy, query)?;
        // Albums, artists and playlists share their room.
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
                    ids: ids(false),
                },
                Listed {
                    kinds: &[Kind::Track],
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
                let mut albums = self.list(
                    "SELECT item.id FROM credit CROSS JOIN item ON item.n = credit.owner
                     WHERE credit.copy = ?1 AND credit.artist = ?2 AND item.type = 'album'",
                    params![self.copy, id],
                )?;
                albums.extend(self.albums_of(&tracks)?);
                self.add_albums(&albums)?;
            }
        }
        self.add_tracks(&tracks)?;
        // Its images and attachments.
        let contained = self.list(
            "SELECT id FROM item WHERE copy = ?1 AND type IN ('attachment', 'image') AND owner = ?2",
            params![self.copy, id],
        )?;
        self.ids.extend(contained);
        Ok(())
    }

    /// Reads a stretch of a list with what it names, as `libraryStretch` does.
    pub fn stretch(mut self, request: &StretchRequest<'_>) -> Result<Stretch> {
        let (offset, limit) = (request.offset, request.limit);
        let mut items: Vec<(Kind, String)> = Vec::new();
        let counts;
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
            // The best go first, and among equals the kinds as they were asked for.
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
            let mut skipped = offset;
            for &kind in request.kinds {
                let room = limit - items.len() as u32;
                if room > 0 && skipped < counts.of(kind) {
                    let ids = self.first(kind, request.recent, room, skipped)?;
                    items.extend(ids.into_iter().map(|id| (kind, id)));
                }
                skipped = skipped.saturating_sub(counts.of(kind));
            }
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
            total: request.kinds.iter().map(|&kind| counts.of(kind)).sum(),
            counts,
            entities: self.listed(None)?,
            collections: self.collection_counts()?,
            ids: items.into_iter().map(|(_, id)| id).collect(),
        })
    }

    fn entities(&self) -> Result<Vec<Box<RawValue>>> {
        self.read(
            "SELECT value FROM entity WHERE copy = ?1 AND id = ?2 AND ?3 IS NULL",
            None,
        )
    }

    /// The same for lists, with the entries of no playlist but the one that a page is of.
    fn listed(&self, shown: Option<&str>) -> Result<Vec<Box<RawValue>>> {
        self.read(
            "SELECT IIF(item.type = 'playlist' AND item.id IS NOT ?3,
               json_set(entity.value, '$.entries', json('[]')), entity.value)
             FROM entity CROSS JOIN item USING (n) WHERE entity.copy = ?1 AND entity.id = ?2",
            shown,
        )
    }

    fn read(&self, sql: &str, shown: Option<&str>) -> Result<Vec<Box<RawValue>>> {
        let mut statement = self.connection.prepare_cached(sql)?;
        let mut entities = Vec::with_capacity(self.ids.len());
        for id in &self.ids {
            let value: Option<String> = statement
                .query_row(params![self.copy, id, shown], |row| row.get(0))
                .optional()?;
            if let Some(value) = value {
                entities.push(RawValue::from_string(value)?);
            }
        }
        Ok(entities)
    }
}

/// The same as in `entitiesWithContents` of `apps/api`.
const CONTENTS: &str = "
WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(?2)),
  asked_items AS MATERIALIZED (
    SELECT item.* FROM asked CROSS JOIN entity ON entity.copy = ?1 AND entity.id = asked.id
    CROSS JOIN item ON item.n = entity.n
  ),
  tracks AS MATERIALIZED (
    SELECT n, owner FROM asked_items WHERE type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS album
      CROSS JOIN item ON item.copy = ?1 AND item.type = 'track' AND item.owner = album.id
      WHERE album.type = 'album'
    UNION SELECT item.n, item.owner FROM asked
      CROSS JOIN credit ON credit.copy = ?1 AND credit.artist = asked.id
      CROSS JOIN item ON item.n = credit.owner WHERE item.type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS playlist
      CROSS JOIN entry ON entry.playlist = playlist.n
      CROSS JOIN entity ON entity.copy = ?1 AND entity.id = entry.track
      CROSS JOIN item ON item.n = entity.n WHERE playlist.type = 'playlist'
  ),
  albums AS MATERIALIZED (
    SELECT id FROM asked_items WHERE type = 'album'
    UNION SELECT owner FROM tracks
  ),
  owners AS MATERIALIZED (SELECT id FROM asked UNION SELECT id FROM albums)
SELECT entity.id FROM tracks CROSS JOIN entity USING (n)
UNION SELECT id FROM albums
UNION SELECT credit.artist FROM tracks CROSS JOIN credit ON credit.owner = tracks.n
UNION SELECT credit.artist FROM albums
  CROSS JOIN entity ON entity.copy = ?1 AND entity.id = albums.id
  CROSS JOIN credit ON credit.owner = entity.n
UNION SELECT item.id FROM owners
  CROSS JOIN item ON item.copy = ?1 AND item.type = 'image' AND item.owner = owners.id
UNION SELECT item.id FROM albums
  CROSS JOIN item ON item.copy = ?1 AND item.type = 'attachment' AND item.owner = albums.id";

const REFERRING: &str = "
WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(?2)),
  owned AS MATERIALIZED (
    SELECT item.id FROM asked CROSS JOIN item
      ON item.copy = ?1 AND item.type IN ('attachment', 'track') AND item.owner = asked.id
  )
SELECT id FROM owned
UNION SELECT item.id FROM asked CROSS JOIN tagged ON tagged.copy = ?1 AND tagged.tag = asked.id
  CROSS JOIN item ON item.n = tagged.owner
UNION SELECT item.id FROM (SELECT id FROM asked UNION SELECT id FROM owned) AS listed
  CROSS JOIN entry ON entry.track = listed.id
  CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = ?1";
