//! Compares answers with those of `packages/core`, which `tools/contracts` writes down.

use rusqlite::Connection;
use serde_json::{Value, json};
use streamist_library::{ArtistCounts, Request, SCHEMA, Store, answer, unpack_ids};

fn library(entities: &[Value]) -> Connection {
    let mut connection = Connection::open_in_memory().unwrap();
    connection.execute_batch(SCHEMA).unwrap();
    let entities: Vec<_> = entities.iter().map(Value::to_string).collect();
    let transaction = connection.transaction().unwrap();
    // In steps, the last first, and some twice, as changes may arrive.
    for step in entities.rchunks(17).chain(entities.chunks(31)) {
        Store::new(&transaction, 1)
            .apply(step.iter().map(String::as_str), [])
            .unwrap();
    }
    transaction.commit().unwrap();
    connection
}

#[test]
fn answers_as_the_core_does() {
    let mut lines = include_str!("answers.snap")
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap());
    let connection = library(lines.next().unwrap()["entities"].as_array().unwrap());
    let artist_counts = ArtistCounts::default();
    let mut compared = 0;
    for line in lines {
        let path = line["path"].as_str().unwrap();
        let (route, query) = path.split_once('?').unwrap();
        let request = Request::parse("GET", route, query, &[]).unwrap();
        let answered = answer(&connection, &artist_counts, 1, 7, &request).unwrap();
        let mut answered: Value = serde_json::from_str(&answered).unwrap();
        let data = &mut answered["data"];
        assert_eq!(data["revision"], 7);
        if let Some(entities) = data["entities"].as_array() {
            let mut ids: Vec<_> = entities.iter().map(|each| each["id"].to_string()).collect();
            ids.sort();
            data["entities"] = ids
                .iter()
                .map(|id| serde_json::from_str::<Value>(id).unwrap())
                .collect();
        }
        if route == "/library/track-ids" {
            data["ids"] = json!(unpack_ids(data["ids"].as_str().unwrap()));
        }
        for (name, expected) in line["answer"].as_object().unwrap() {
            assert_eq!(&data[name], expected, "{name} of {path}");
        }
        compared += 1;
    }
    assert!(compared > 80);
}
