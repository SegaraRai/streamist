use std::collections::HashMap;

use rusqlite::{Connection, params_from_iter, types::Value};
use streamist_search::{MatchRank, SearchText, TextMatcher, can_be_read, fold_text, letters_of};

use crate::{Kind, Result};

/// A match, in the order of results: by rank, then kind, then as its list goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Match {
    pub n: i64,
    pub id: String,
    pub kind: Kind,
    pub rank: MatchRank,
}

/// The conditions that every match fulfils, so that the matcher sees few others.
fn narrowing(needle: &str, parameters: &mut Vec<Value>) -> String {
    let words: Vec<String> = needle
        .split_whitespace()
        .map(letters_of)
        .filter(|letters| !letters.is_empty())
        .collect();
    if words.is_empty() {
        // Punctuation alone is found as it is, within one text unless it has spaces.
        if needle.is_empty() || needle.contains(char::is_whitespace) {
            return "TRUE".to_owned();
        }
        parameters.push(needle.to_owned().into());
        return format!("instr(searched.folded, ?{}) > 0", parameters.len());
    }
    words
        .into_iter()
        .map(|letters| {
            let read = can_be_read(&letters);
            parameters.push(letters.into());
            let written = format!("instr(searched.letters, ?{}) > 0", parameters.len());
            if read {
                format!("({written} OR searched.readable = 1)")
            } else {
                written
            }
        })
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// Finds what matches `text` among all kinds.
pub fn search(connection: &Connection, copy: i64, text: &str) -> Result<Vec<Match>> {
    let mut matcher = TextMatcher::new(text);
    let mut parameters = vec![Value::from(copy)];
    let narrowed = narrowing(&fold_text(matcher.needle()), &mut parameters);
    let mut found = Vec::new();
    {
        let mut statement = connection.prepare_cached(&format!(
            "SELECT searched.n, searched.folded, searched.letters FROM searched
             WHERE searched.copy = ?1 AND {narrowed}"
        ))?;
        let mut rows = statement.query(params_from_iter(parameters))?;
        let mut together = String::new();
        let mut each = Vec::new();
        while let Some(row) = rows.next()? {
            let folded = row.get_ref(1)?.as_str().map_err(rusqlite::Error::from)?;
            let letters = row.get_ref(2)?.as_str().map_err(rusqlite::Error::from)?;
            together.clear();
            together.extend(folded.chars().map(|c| if c == '\n' { ' ' } else { c }));
            // The rows go before the next is read, but the matcher keeps what it needs of them.
            each.clear();
            each.extend(
                folded
                    .split('\n')
                    .zip(letters.split('\n'))
                    .map(|(folded, letters)| (folded.to_owned(), letters.to_owned())),
            );
            let texts: Vec<_> = each
                .iter()
                .map(|(folded, letters)| SearchText { folded, letters })
                .collect();
            if let Some(rank) = matcher.rank(&texts, &together) {
                found.push((row.get::<_, i64>(0)?, rank));
            }
        }
    }
    sorted(connection, found)
}

type Order = (Option<String>, i64, i64, String);

fn sorted(connection: &Connection, found: Vec<(i64, MatchRank)>) -> Result<Vec<Match>> {
    let mut item = connection.prepare_cached(
        "SELECT type, id, owner, disc, number, created, sort_key FROM item WHERE n = ?1",
    )?;
    let mut matches: Vec<(Order, Match)> = Vec::with_capacity(found.len());
    for (n, rank) in found {
        matches.push(item.query_row([n], |row| {
            let kind: Kind = row.get(0)?;
            let id: String = row.get(1)?;
            let by = match kind {
                Kind::Track => row.get(2)?,
                Kind::Album => row.get(5)?,
                Kind::Artist | Kind::Playlist => row.get(6)?,
            };
            let disc = row.get::<_, Option<i64>>(3)?.unwrap_or_default();
            let number = row.get::<_, Option<i64>>(4)?.unwrap_or_default();
            Ok(((by, disc, number, id.clone()), Match { n, id, kind, rank }))
        })?);
    }
    matches.sort_unstable_by(|(left, a), (right, b)| {
        (a.rank, a.kind).cmp(&(b.rank, b.kind)).then_with(|| {
            // Albums go from the newest to the oldest.
            if a.kind == Kind::Album {
                right.cmp(left)
            } else {
                left.cmp(right)
            }
        })
    });
    Ok(matches.into_iter().map(|(_, found)| found).collect())
}

/// How many matches there are of each kind.
pub fn counts(matches: &[Match]) -> HashMap<Kind, u32> {
    let mut counts = HashMap::new();
    for each in matches {
        *counts.entry(each.kind).or_default() += 1;
    }
    counts
}
