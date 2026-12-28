use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{
    Connection, OptionalExtension, ToSql, params,
    types::{FromSql, FromSqlError, FromSqlResult, ValueRef},
};
use serde::Serialize;
use serde_json::value::RawValue;

use crate::{Result, search};

/// What has lists, in the order in which results show them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Kind {
    Track,
    Album,
    Artist,
    Playlist,
}

impl Kind {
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
        match value.as_str()? {
            "track" => Ok(Self::Track),
            "album" => Ok(Self::Album),
            "artist" => Ok(Self::Artist),
            "playlist" => Ok(Self::Playlist),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub album: u32,
    pub artist: u32,
    pub playlist: u32,
    pub track: u32,
}

impl Counts {
    fn of(self, kind: Kind) -> u32 {
        match kind {
            Kind::Track => self.track,
            Kind::Album => self.album,
            Kind::Artist => self.artist,
            Kind::Playlist => self.playlist,
        }
    }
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
    pub track_counts: BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credited_track_counts: Option<BTreeMap<String, u32>>,
    pub entities: Vec<Box<RawValue>>,
}

/// Reads one copy of a library. It collects the entities to answer with, and counts their tracks.
pub struct Reader<'a> {
    connection: &'a Connection,
    copy: i64,
    ids: BTreeSet<String>,
    track_counts: BTreeMap<String, u32>,
    credited_track_counts: Option<BTreeMap<String, u32>>,
}

impl<'a> Reader<'a> {
    #[must_use]
    pub fn new(connection: &'a Connection, copy: i64) -> Self {
        Self {
            connection,
            copy,
            ids: BTreeSet::new(),
            track_counts: BTreeMap::new(),
            credited_track_counts: None,
        }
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

    /// Adds tracks with their albums.
    fn add_tracks(&mut self, ids: &[String]) -> Result<()> {
        self.add_named(ids)?;
        let albums = self.list(
            "SELECT DISTINCT item.owner FROM json_each(?2) AS asked
             CROSS JOIN entity ON entity.copy = ?1 AND entity.id = asked.value
             CROSS JOIN item ON item.n = entity.n WHERE item.owner IS NOT NULL",
            params![self.copy, serde_json::to_string(ids)?],
        )?;
        self.add_named(&albums)
    }

    /// Adds artists, and counts the tracks they perform and those that credit them in any role.
    fn add_artists(&mut self, ids: &[String]) -> Result<()> {
        self.ids.extend(ids.iter().cloned());
        let sql = |condition: &str| {
            format!(
                "SELECT COUNT(*) FROM (
                   SELECT item.n FROM credit CROSS JOIN item ON item.n = credit.owner
                   WHERE credit.copy = ?1 AND credit.artist = ?2 AND {condition}
                     AND item.type = 'track'
                   UNION
                   SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
                   CROSS JOIN item AS track
                     ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
                   WHERE credit.copy = ?1 AND credit.artist = ?2 AND {condition}
                     AND album.type = 'album'
                 )"
            )
        };
        let mut performed = std::mem::take(&mut self.track_counts);
        self.count(&sql("credit.performs"), ids, &mut performed)?;
        self.track_counts = performed;
        let mut credited = BTreeMap::new();
        self.count(&sql("TRUE"), ids, &mut credited)?;
        self.credited_track_counts = Some(credited);
        Ok(())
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

    pub fn counts(&self) -> Result<Counts> {
        let count = |kind: Kind| {
            self.connection
                .prepare_cached("SELECT COUNT(*) FROM item WHERE copy = ?1 AND type = ?2")?
                .query_row(params![self.copy, kind.name()], |row| row.get(0))
        };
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

    /// All tracks in the order of their list.
    pub fn track_ids(&self) -> Result<Vec<String>> {
        self.first(Kind::Track, false, i64::MAX as u32, 0)
    }

    /// Reads a stretch of a list with what it names, as `libraryStretch` does.
    pub fn stretch(mut self, request: &StretchRequest<'_>) -> Result<Stretch> {
        let (offset, limit) = (request.offset, request.limit);
        let mut items: Vec<(Kind, String)> = Vec::new();
        let counts;
        if let Some(collection) = request.collection {
            let ids = self.collection_tracks(collection, i64::MAX as u32, 0)?;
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
            let found = search::counts(&matches);
            let of = |kind| found.get(&kind).copied().unwrap_or_default();
            counts = Counts {
                album: of(Kind::Album),
                artist: of(Kind::Artist),
                playlist: of(Kind::Playlist),
                track: of(Kind::Track),
            };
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
        if request.kinds.contains(&Kind::Artist) {
            self.add_artists(&of(Kind::Artist))?;
        }
        self.add_playlists(&of(Kind::Playlist))?;
        Ok(Stretch {
            total: request.kinds.iter().map(|&kind| counts.of(kind)).sum(),
            counts,
            entities: self.entities()?,
            ids: items.into_iter().map(|(_, id)| id).collect(),
            track_counts: self.track_counts,
            credited_track_counts: self.credited_track_counts,
        })
    }

    fn entities(&self) -> Result<Vec<Box<RawValue>>> {
        let mut statement = self
            .connection
            .prepare_cached("SELECT value FROM entity WHERE copy = ?1 AND id = ?2")?;
        let mut entities = Vec::with_capacity(self.ids.len());
        for id in &self.ids {
            let value: Option<String> = statement
                .query_row(params![self.copy, id], |row| row.get(0))
                .optional()?;
            if let Some(value) = value {
                entities.push(RawValue::from_string(value)?);
            }
        }
        Ok(entities)
    }
}
