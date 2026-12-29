use std::{collections::HashSet, fmt::Write};

use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::value::RawValue;
use streamist_search::{ComparedName, artist_name_key, name_sort_key};

use crate::{
    ArtistCounts, Kind, Reader, Result, Store, StretchRequest,
    ids::pack_ids,
    request::{Played, Request},
};

/// `LIMITS.playlistTracks`
const PLAYED_TRACKS: usize = 10_000;

#[derive(Serialize)]
struct Answer<T> {
    ok: bool,
    data: Data<T>,
}

#[derive(Serialize)]
struct Data<T> {
    revision: i64,
    #[serde(flatten)]
    data: T,
}

#[derive(Serialize)]
struct Entities {
    entities: Vec<Box<RawValue>>,
    next: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackIds {
    started_at: String,
    ids: String,
}

#[derive(Serialize)]
struct Artists {
    artists: Vec<Artist>,
}

#[derive(Serialize)]
struct Artist {
    id: String,
    title: String,
    aliases: Vec<String>,
    credits: u32,
}

#[derive(Serialize)]
struct Similar {
    total: usize,
    collections: Vec<Collection>,
}

#[derive(Serialize)]
struct Collection {
    id: String,
    title: String,
}

fn json<T: Serialize>(revision: i64, data: T) -> Result<String> {
    Ok(serde_json::to_string(&Answer {
        ok: true,
        data: Data { revision, data },
    })?)
}

/// Answers a request from a copy, as the server would at this revision. `Request::Stored` needs a
/// connection that can write.
pub fn answer(
    connection: &Connection,
    artist_counts: &ArtistCounts,
    copy: i64,
    revision: i64,
    request: &Request,
) -> Result<String> {
    let reader = Reader::new(connection, copy).keeping(artist_counts);
    match request {
        Request::Part { view, query } => json(revision, reader.part(view, query)?),
        Request::List {
            kinds,
            query,
            collection,
            recent,
            offset,
            limit,
        } => json(
            revision,
            reader.stretch(&StretchRequest {
                kinds,
                query: query.as_deref(),
                collection: collection.as_deref(),
                recent: *recent,
                offset: *offset,
                limit: *limit,
            })?,
        ),
        Request::TrackIds { of, started_at } => {
            let started_at = match started_at {
                Some(started_at) => started_at.clone(),
                None => start_time(connection, copy)?,
            };
            let ids = match of {
                Played::Library => reader.context_tracks(None, &started_at)?,
                Played::Artist(id) => reader.context_tracks(Some(id), &started_at)?,
                Played::Collection(id) => reader.collection_tracks(id, PLAYED_TRACKS as u32, 0)?,
                Played::Search(query) => reader.found_tracks(query, PLAYED_TRACKS)?,
            };
            json(
                revision,
                TrackIds {
                    started_at,
                    ids: pack_ids(&ids),
                },
            )
        }
        Request::Entities { ids, besides } => json(
            revision,
            Entities {
                entities: reader.asked(ids, *besides)?,
                next: None,
            },
        ),
        Request::Stored { ids, referred } => {
            // Undone at the end, as the transaction is not committed.
            let transaction = connection.unchecked_transaction()?;
            Store::new(&transaction, copy).reveal()?;
            let entities = Reader::new(&transaction, copy).referring(ids, referred)?;
            json(
                revision,
                Entities {
                    entities,
                    next: None,
                },
            )
        }
        Request::ArtistsNamed { names } => json(
            revision,
            Artists {
                artists: artists_named(connection, copy, names)?,
            },
        ),
        Request::Similar { kind, id, limit } => json(
            revision,
            similar(connection, copy, *kind, id, *limit as usize)?,
        ),
    }
}

/// When a queue starts: now, but no earlier than the last track was added, by whatever clock.
fn start_time(connection: &Connection, copy: i64) -> Result<String> {
    Ok(connection.query_row(
        "SELECT MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE(MAX(created), ''))
         FROM item WHERE copy = ?1 AND type = 'track'",
        [copy],
        |row| row.get(0),
    )?)
}

#[derive(Clone, Debug)]
struct Named {
    id: String,
    title: String,
    aliases: Vec<String>,
}

/// The names of all albums or artists.
fn names_of(connection: &Connection, copy: i64, kind: Kind) -> Result<Vec<Named>> {
    let mut statement = connection.prepare_cached(
        "SELECT item.id,
           COALESCE(json_extract(entity.value, '$.title'), json_extract(entity.value, '$.name'), ''),
           COALESCE(json_extract(entity.value, '$.aliases'), '[]')
         FROM item CROSS JOIN entity USING (n)
         WHERE item.copy = ?1 AND item.type = ?2 ORDER BY item.id",
    )?;
    let rows = statement.query_map(params![copy, kind.name()], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?))
    })?;
    rows.map(|row| {
        let (id, title, aliases) = row?;
        Ok(Named {
            id,
            title,
            aliases: serde_json::from_str(&aliases)?,
        })
    })
    .collect()
}

fn artists_named(connection: &Connection, copy: i64, names: &[String]) -> Result<Vec<Artist>> {
    let wanted: HashSet<String> = names.iter().map(|name| artist_name_key(name)).collect();
    let mut credits =
        connection.prepare_cached("SELECT COUNT(*) FROM credit WHERE copy = ?1 AND artist = ?2")?;
    names_of(connection, copy, Kind::Artist)?
        .into_iter()
        .filter(|artist| {
            std::iter::once(&artist.title)
                .chain(&artist.aliases)
                .any(|name| wanted.contains(&artist_name_key(name)))
        })
        .map(|Named { id, title, aliases }| {
            Ok(Artist {
                credits: credits.query_row(params![copy, id], |row| row.get(0))?,
                id,
                title,
                aliases,
            })
        })
        .collect()
}

fn similar(
    connection: &Connection,
    copy: i64,
    kind: Kind,
    id: &str,
    limit: usize,
) -> Result<Similar> {
    let mut others = names_of(connection, copy, kind)?;
    let subject = others
        .iter()
        .position(|each| each.id == id)
        .map(|index| others.remove(index));
    let total = others.len();
    let compared = |named: &Named| -> Vec<ComparedName> {
        std::iter::once(&named.title)
            .chain(&named.aliases)
            .map(|name| ComparedName::new(name))
            .collect()
    };
    let collections = subject.map_or_else(Vec::new, |subject| {
        let subject = compared(&subject);
        let mut ranked: Vec<_> = others
            .into_iter()
            .map(|other| {
                let distance = compared(&other)
                    .iter()
                    .flat_map(|name| subject.iter().map(|each| each.distance(name)))
                    .fold(f64::INFINITY, f64::min);
                (distance, name_sort_key(&other.title), other)
            })
            .collect();
        ranked.sort_by(|(left, a, _), (right, b, _)| left.total_cmp(right).then_with(|| a.cmp(b)));
        ranked
            .into_iter()
            .take(limit)
            .map(|(_, _, Named { id, title, .. })| Collection { id, title })
            .collect()
    });
    Ok(Similar { total, collections })
}

/// A response to `GET /bootstrap` without what the host adds: `{"revision":…,"entities":…,"part":…}`.
pub fn page(
    connection: &Connection,
    artist_counts: &ArtistCounts,
    copy: i64,
    revision: i64,
    view: &str,
    query: &str,
) -> Result<String> {
    let part = Reader::new(connection, copy)
        .keeping(artist_counts)
        .part(view, query)?;
    let mut json = String::new();
    // Writing to a string does not fail.
    let _ = write!(json, r#"{{"revision":{revision},"#);
    json.push_str(&serde_json::to_string(&part)?[1..]);
    Ok(json)
}
