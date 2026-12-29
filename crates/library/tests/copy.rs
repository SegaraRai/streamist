//! Tests for applying server deltas to a local library replica regardless of arrival order.

use rusqlite::Connection;
use serde_json::{Value, json};
use streamist_library::{
    ArtistCounts, Kind, Reader, Request, SCHEMA, Store, Stretch, StretchRequest, answer,
};

const ALL: [Kind; 4] = [Kind::Track, Kind::Album, Kind::Artist, Kind::Playlist];

struct Library(Connection, ArtistCounts);

impl Library {
    fn new() -> Self {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .pragma_update(None, "foreign_keys", true)
            .unwrap();
        connection.execute_batch(SCHEMA).unwrap();
        Self(connection, ArtistCounts::default())
    }

    fn apply(&mut self, copy: i64, entities: &[Value], deleted: &[&str]) {
        let entities: Vec<_> = entities.iter().map(Value::to_string).collect();
        let transaction = self.0.transaction().unwrap();
        Store::new(&transaction, copy)
            .apply(entities.iter().map(String::as_str), deleted.iter().copied())
            .unwrap();
        transaction.commit().unwrap();
    }

    fn set_pending(&mut self, copy: i64, entities: &[Value], deleted: &[&str]) {
        let entities: Vec<_> = entities.iter().map(Value::to_string).collect();
        let transaction = self.0.transaction().unwrap();
        Store::new(&transaction, copy)
            .set_pending(entities.iter().map(String::as_str), deleted.iter().copied())
            .unwrap();
        transaction.commit().unwrap();
    }

    fn ask(&self, path: &str, body: &Value) -> Value {
        let request = Request::parse("POST", path, "", body.to_string().as_bytes()).unwrap();
        let answered = answer(&self.0, &self.1, 1, 1, &request).unwrap();
        serde_json::from_str::<Value>(&answered).unwrap()["data"].clone()
    }

    fn ids_of(&self, path: &str, body: &Value) -> Vec<String> {
        self.ask(path, body)["entities"]
            .as_array()
            .unwrap()
            .iter()
            .map(|each| each["id"].as_str().unwrap().to_owned())
            .collect()
    }

    fn read(&self, copy: i64, request: StretchRequest<'_>) -> Stretch {
        Reader::new(&self.0, copy)
            .keeping(&self.1)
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
    assert_eq!(artists.collections.track_counts["x"], 1);
    assert_eq!(artists.collections.track_counts["y"], 2);
    assert_eq!(artists.collections.credited_track_counts["x"], 2);
}

#[test]
fn recomputes_artist_counts_after_mutation() {
    let path = std::env::temp_dir().join(format!("streamist-counts-{}", std::process::id()));
    let _ = std::fs::remove_file(&path);
    let write = |entities: &[Value], deleted: &[&str]| {
        // Use separate read and write connections, matching production behavior.
        let mut writer = Connection::open(&path).unwrap();
        let transaction = writer.transaction().unwrap();
        let entities: Vec<_> = entities.iter().map(Value::to_string).collect();
        Store::new(&transaction, 1)
            .apply(entities.iter().map(String::as_str), deleted.iter().copied())
            .unwrap();
        transaction.commit().unwrap();
    };
    Connection::open(&path)
        .unwrap()
        .execute_batch(SCHEMA)
        .unwrap();
    let reader = Connection::open(&path).unwrap();
    let counts = ArtistCounts::default();
    let performed = || {
        Reader::new(&reader, 1)
            .keeping(&counts)
            .part("artists", "", None)
            .unwrap()
            .part
            .collections
            .track_counts["x"]
    };
    write(
        &[
            artist("x", "Aoi"),
            track("one", "a", 1, "x", "primary"),
            track("two", "a", 2, "x", "primary"),
        ],
        &[],
    );
    assert_eq!((performed(), performed()), (2, 2));
    write(&[], &["two"]);
    assert_eq!(performed(), 1);
    drop(reader);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn isolates_replicas_and_removes_deleted_entities() {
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
    // List responses include playlist track counts instead of full entry lists.
    let listed = library.read(
        2,
        StretchRequest {
            kinds: &[Kind::Playlist],
            ..StretchRequest::default()
        },
    );
    let playlist: Value = serde_json::from_str(listed.entities[0].get()).unwrap();
    assert_eq!(playlist["entries"], json!([]));
    assert_eq!(listed.collections.track_counts["p"], 2);
    let page = Reader::new(&library.0, 2)
        .part("collection:p", "", None)
        .unwrap();
    let own = page
        .entities
        .iter()
        .find(|each| each.get().contains("trackId"));
    assert!(own.is_some());

    assert_eq!(entries(1), ["one"]);
    assert_eq!(entries(2), ["two", "one"]);
    assert_eq!(library.found(1, "two"), Vec::<String>::new());
}

#[test]
fn reads_entities_with_related_entities() {
    let mut library = Library::new();
    library.apply(
        1,
        &[
            artist("x", "Aoi"),
            artist("y", "Haru"),
            album("a", "Morning", "y"),
            track("one", "a", 1, "x", "composer"),
            track("two", "a", 2, "x", "vocalist"),
            json!({ "entityType": "image", "id": "i", "owner": { "type": "album", "id": "a" } }),
            json!({ "entityType": "attachment", "id": "f", "albumId": "a" }),
            json!({ "entityType": "playlist", "id": "p", "title": "Set",
                "entries": [{ "id": "1", "trackId": "two" }] }),
        ],
        &[],
    );
    let read = |ids: Value, besides: &str| {
        library.ids_of("/library/entities", &json!({ "ids": ids, besides: true }))
    };
    assert_eq!(read(json!(["one", "gone"]), "other"), ["one"]);
    assert_eq!(read(json!(["one"]), "names"), ["a", "one", "x", "y"]);
    assert_eq!(read(json!(["two"]), "around"), ["a", "p", "two", "x", "y"]);
    assert_eq!(
        read(json!(["p"]), "contents"),
        ["a", "f", "i", "p", "two", "x", "y"]
    );
    assert_eq!(
        library.ask("/library/artists/named", &json!({ "names": ["ＡＯＩ"] }))["artists"],
        json!([{ "id": "x", "title": "Aoi", "aliases": [], "credits": 2 }])
    );
}

#[test]
fn overlays_pending_edits_over_server_state() {
    let mut library = Library::new();
    library.apply(
        1,
        &[
            artist("x", "Aoi"),
            album("a", "Morning", "x"),
            track("one", "a", 1, "x", "primary"),
            json!({ "entityType": "playlist", "id": "p", "title": "Set",
                "entries": [{ "id": "1", "trackId": "one" }] }),
        ],
        &[],
    );
    library.set_pending(1, &[artist("x", "Haru"), artist("new", "Sora")], &["one"]);
    assert_eq!(library.found(1, "haru"), ["a", "x"]);
    assert_eq!(library.found(1, "sora"), ["new"]);
    assert!(library.found(1, "one").is_empty());

    // The server does not have this entity yet, so recomputing pending edits starts from an empty base.
    let stored = library.ask(
        "/library/pending/entities",
        &json!({ "ids": ["x", "new"], "referred": ["a"] }),
    );
    let stored = stored["entities"].as_array().unwrap();
    let ids: Vec<_> = stored.iter().map(|each| &each["id"]).collect();
    assert_eq!(ids, ["one", "p", "x"]);
    assert_eq!(stored[2]["name"], "Aoi");
    assert_eq!(library.found(1, "haru"), ["a", "x"]);

    // Server updates remain shadowed by pending edits until the pending overlay is cleared.
    library.apply(1, &[artist("x", "Umi"), album("a", "Evening", "x")], &[]);
    assert_eq!(library.found(1, "haru evening"), ["a"]);
    library.set_pending(1, &[], &[]);
    assert_eq!(library.found(1, "umi"), ["one", "a", "x"]);
    assert!(library.found(1, "sora").is_empty());
}
