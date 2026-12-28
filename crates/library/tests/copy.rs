//! A copy follows what the server sends, in whatever order.

use rusqlite::Connection;
use serde_json::{Value, json};
use streamist_library::{Kind, Reader, SCHEMA, Store, Stretch, StretchRequest};

const ALL: [Kind; 4] = [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist];

struct Library(Connection);

impl Library {
    fn new() -> Self {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        Self(connection)
    }

    fn apply(&mut self, copy: i64, entities: &[Value], deleted: &[&str]) {
        let entities: Vec<_> = entities.iter().map(Value::to_string).collect();
        let transaction = self.0.transaction().unwrap();
        Store::new(&transaction, copy)
            .apply(entities.iter().map(String::as_str), deleted.iter().copied())
            .unwrap();
        transaction.commit().unwrap();
    }

    fn read(&self, copy: i64, request: StretchRequest<'_>) -> Stretch {
        Reader::new(&self.0, copy)
            .stretch(&StretchRequest {
                limit: 100,
                ..request
            })
            .unwrap()
    }

    fn found(&self, copy: i64, query: &str) -> Vec<String> {
        self.read(
            copy,
            StretchRequest {
                kinds: &ALL,
                query: Some(query),
                ..StretchRequest::default()
            },
        )
        .ids
    }
}

fn artist(id: &str, name: &str) -> Value {
    json!({ "entityType": "artist", "id": id, "name": name, "aliases": [] })
}

fn credits(artist: &str, role: &str) -> Value {
    json!([{ "artistId": artist, "creditedAs": null, "leadingJoin": null, "role": role }])
}

fn album(id: &str, title: &str, artist: &str) -> Value {
    json!({ "entityType": "album", "id": id, "title": title, "credits": credits(artist, "primary") })
}

fn track(id: &str, album: &str, number: i64, artist: &str, role: &str) -> Value {
    json!({
        "entityType": "track", "id": id, "title": id, "albumId": album,
        "discNumber": 1, "trackNumber": number, "credits": credits(artist, role),
    })
}

#[test]
fn finds_items_by_names_that_arrive_or_change_later() {
    let mut library = Library::new();
    library.apply(1, &[track("one", "a", 1, "x", "composer")], &[]);
    assert!(library.found(1, "aoi").is_empty());
    library.apply(1, &[album("a", "Morning", "y"), artist("x", "Aoi")], &[]);
    assert_eq!(library.found(1, "aoi"), ["one", "x"]);
    assert_eq!(library.found(1, "morning"), ["one", "a"]);

    library.apply(1, &[artist("x", "Haru"), album("a", "Evening", "y")], &[]);
    assert!(library.found(1, "aoi").is_empty());
    assert!(library.found(1, "morning").is_empty());
    assert_eq!(library.found(1, "haru evening"), ["one"]);
}

#[test]
fn counts_the_tracks_of_artists_by_role() {
    let mut library = Library::new();
    library.apply(
        1,
        &[
            artist("x", "Aoi"),
            artist("y", "Haru"),
            album("a", "Morning", "y"),
            track("one", "a", 1, "x", "composer"),
            track("two", "a", 2, "x", "vocalist"),
        ],
        &[],
    );
    let artists = library.read(
        1,
        StretchRequest {
            kinds: &[Kind::Artist],
            ..StretchRequest::default()
        },
    );
    assert_eq!(artists.ids, ["x", "y"]);
    assert_eq!(artists.track_counts["x"], 1);
    assert_eq!(artists.track_counts["y"], 2);
    assert_eq!(artists.credited_track_counts.unwrap()["x"], 2);
}

#[test]
fn keeps_copies_apart_and_forgets_what_is_gone() {
    let mut library = Library::new();
    let playlist = json!({
        "entityType": "playlist", "id": "p", "title": "Set",
        "entries": [{ "id": "1", "trackId": "two" }, { "id": "2", "trackId": "one" }],
    });
    let entities = [
        track("one", "a", 1, "x", "primary"),
        track("two", "a", 2, "x", "primary"),
        playlist,
    ];
    library.apply(1, &entities, &[]);
    library.apply(2, &entities, &[]);
    library.apply(1, &[], &["two"]);
    let entries = |copy| {
        library
            .read(
                copy,
                StretchRequest {
                    kinds: &[Kind::Track],
                    collection: Some("p"),
                    ..StretchRequest::default()
                },
            )
            .ids
    };
    assert_eq!(entries(1), ["one"]);
    assert_eq!(entries(2), ["two", "one"]);
    assert_eq!(library.found(1, "two"), Vec::<String>::new());
}
