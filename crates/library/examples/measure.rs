//! Measures a copy of a library: `measure <entities.ndjson> <new database>`.

use std::{
    error::Error,
    fs::File,
    io::{BufRead, BufReader},
    time::Instant,
};

use rusqlite::Connection;
use streamist_library::{Kind, Order, Reader, SCHEMA, Store, StretchRequest};

const ALL: [Kind; 4] = [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist];

fn time<T>(name: &str, run: impl Fn() -> T) -> T {
    let mut times = Vec::new();
    let mut last = None;
    for _ in 0..5 {
        let start = Instant::now();
        last = Some(run());
        times.push(start.elapsed().as_secs_f64() * 1e3);
    }
    let first = times[0];
    times.sort_by(f64::total_cmp);
    println!(
        "{name:<44} first {first:>8.1} ms, median {:>8.1} ms",
        times[2]
    );
    last.unwrap()
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut arguments = std::env::args().skip(1);
    let source = arguments
        .next()
        .ok_or("missing entities NDJSON path argument")?;
    let path = arguments
        .next()
        .ok_or("missing output database path argument")?;
    if !std::path::Path::new(&path).exists() {
        let mut connection = open(&path)?;
        connection.execute_batch(SCHEMA)?;
        let start = Instant::now();
        let mut lines = BufReader::new(File::open(&source)?).lines();
        let mut slowest = 0.0_f64;
        loop {
            let step = lines.by_ref().take(500).collect::<Result<Vec<_>, _>>()?;
            if step.is_empty() {
                break;
            }
            let begun = Instant::now();
            let transaction = connection.transaction()?;
            Store::new(&transaction, 1).apply(step.iter().map(String::as_str), [])?;
            transaction.commit()?;
            slowest = slowest.max(begun.elapsed().as_secs_f64() * 1e3);
        }
        println!(
            "initial sync (batch size 500)                {:>8.1} s, slowest step {slowest:.0} ms",
            start.elapsed().as_secs_f64()
        );
        connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
    }
    println!(
        "database {} MB",
        std::fs::metadata(&path)?.len() / 1_000_000
    );
    time("open and quick_check", || {
        let connection = open(&path).unwrap();
        connection
            .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
            .unwrap()
    });
    time("open", || open(&path).unwrap());
    let mut connection = open(&path)?;
    let tracks = Reader::new(&connection, 1).counts()?.track;
    println!("{tracks} tracks");
    let stretch = |name: &str, request: StretchRequest<'_>| {
        let stretch = time(name, || {
            Reader::new(&connection, 1).stretch(&request).unwrap()
        });
        let bytes = serde_json::to_string(&stretch).unwrap().len();
        println!(
            "  {} of {}, {} kB",
            stretch.ids.len(),
            stretch.total,
            bytes / 1000
        );
        stretch
    };
    let page = |kinds, offset| StretchRequest {
        kinds,
        offset,
        limit: 100,
        ..StretchRequest::default()
    };
    stretch("tracks, first 100", page(&[Kind::Track], 0));
    stretch(
        "tracks, 100 in the middle",
        page(&[Kind::Track], tracks / 2),
    );
    stretch("tracks, last 100", page(&[Kind::Track], tracks - 100));
    stretch("albums, first 100", page(&[Kind::Album], 0));
    stretch("artists, first 100", page(&[Kind::Artist], 0));
    for (name, order) in [
        ("recently updated albums", "recent"),
        ("albums by title", "title"),
        ("albums by artist", "-artist"),
        ("albums by release date", "released"),
    ] {
        let ordered = StretchRequest {
            order: Order::named(order),
            ..page(&[Kind::Album], 0)
        };
        stretch(name, ordered);
    }
    let artists = stretch(
        "artists, 100 in the middle",
        page(&[Kind::Artist], tracks / 30),
    );
    let artist = StretchRequest {
        collection: Some(&artists.ids[0]),
        ..page(&[Kind::Track], 0)
    };
    stretch("tracks of an artist", artist);
    time("order of all tracks", || {
        Reader::new(&connection, 1)
            .context_tracks(None, "2100-01-01T00:00:00.000Z")
            .unwrap()
    });
    for query in [
        "夜空",
        "requiem remix",
        "love",
        "よぞら",
        "せいしゅん きおく",
        "まよなか",
        "zzz",
        "o",
    ] {
        let request = StretchRequest {
            query: Some(query),
            ..page(&ALL, 0)
        };
        stretch(&format!("search {query}"), request);
    }
    let one = |kind: &str| -> Result<String, rusqlite::Error> {
        connection.query_row(
            "SELECT entity.value FROM item JOIN entity USING (n) WHERE item.type = ?1 LIMIT 1",
            [kind],
            |row| row.get(0),
        )
    };
    let edits = [
        ("track", one("track")?),
        ("album", one("album")?),
        ("artist", one("artist")?),
    ];
    for (kind, value) in &edits {
        let start = Instant::now();
        let transaction = connection.transaction()?;
        Store::new(&transaction, 1).apply([value.as_str()], [])?;
        transaction.commit()?;
        println!(
            "one changed {kind:<32} {:>8.1} ms",
            start.elapsed().as_secs_f64() * 1e3
        );
    }
    Ok(())
}

fn open(path: &str) -> rusqlite::Result<Connection> {
    let connection = Connection::open(path)?;
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "synchronous", "NORMAL")?;
    connection.pragma_update(None, "foreign_keys", true)?;
    Ok(connection)
}
