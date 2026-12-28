//! The cases that `packages/core` tests too.

use serde_json::Value;
use streamist_search::{SearchText, TextMatcher, fold_text, letters_of, name_sort_key};

fn cases() -> Value {
    serde_json::from_str(include_str!("../../../packages/core/src/search/cases.json")).unwrap()
}

fn rank(query: &str, texts: &[&str]) -> u64 {
    let prepared: Vec<_> = texts
        .iter()
        .map(|text| {
            let folded = fold_text(text);
            let letters = letters_of(&folded);
            (folded, letters)
        })
        .collect();
    let each: Vec<_> = prepared
        .iter()
        .map(|(folded, letters)| SearchText { folded, letters })
        .collect();
    let together: Vec<_> = each.iter().map(|text| text.folded).collect();
    TextMatcher::new(query)
        .rank(&each, &together.join(" "))
        .map_or(0, |rank| rank as u64)
}

#[test]
fn folds_as_the_core_does() {
    for case in cases()["folds"].as_array().unwrap() {
        assert_eq!(
            fold_text(case[0].as_str().unwrap()),
            case[1].as_str().unwrap()
        );
    }
}

#[test]
fn ranks_as_the_core_does() {
    for case in cases()["ranks"].as_array().unwrap() {
        let query = case[0].as_str().unwrap();
        let texts: Vec<_> = case[1]
            .as_array()
            .unwrap()
            .iter()
            .map(|text| text.as_str().unwrap())
            .collect();
        assert_eq!(
            rank(query, &texts),
            case[2].as_u64().unwrap(),
            "{query} in {texts:?}"
        );
    }
}

#[test]
fn sorts_as_the_core_does() {
    let cases = cases();
    let keys: Vec<_> = cases["sorted"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| name_sort_key(name.as_str().unwrap()))
        .collect();
    assert!(keys.is_sorted(), "{keys:?}");
}
