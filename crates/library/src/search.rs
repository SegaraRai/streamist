use rusqlite::{Connection, params_from_iter, types::Value};
use streamist_search::{MatchRank, SearchText, TextMatcher, can_be_read, letters_of, tag_name_key};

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

/// A query without its `tag:` filters, and the keys of the tags that these name.
#[derive(Debug, Default, PartialEq, Eq)]
struct Query {
    text: String,
    with: Vec<String>,
    without: Vec<String>,
}

impl Query {
    /// Takes out `tag:name`, `tag:"two words"` and `-tag:name`, as `parseLibraryQuery` does.
    fn parse(query: &str) -> Self {
        let mut parsed = Self::default();
        let mut rest = query;
        let mut starts = true;
        while let Some(first) = rest.chars().next() {
            if starts && let Some((name, without, after)) = tag_filter(rest) {
                let key = tag_name_key(name);
                if !key.is_empty() {
                    let keys = if without {
                        &mut parsed.without
                    } else {
                        &mut parsed.with
                    };
                    keys.push(key);
                }
                rest = after;
                // A quoted name may be followed by a word.
                starts = false;
                continue;
            }
            starts = first.is_whitespace();
            if !starts {
                parsed.text.push(first);
            } else if !parsed.text.ends_with(' ') {
                parsed.text.push(' ');
            }
            rest = &rest[first.len_utf8()..];
        }
        parsed.text = parsed.text.trim().to_owned();
        parsed
    }
}

/// The name of the filter at the start of `text`, whether it excludes, and what follows.
fn tag_filter(text: &str) -> Option<(&str, bool, &str)> {
    let (without, rest) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let named = rest
        .get(..4)
        .filter(|start| start.eq_ignore_ascii_case("tag:"))
        .map(|_| &rest[4..])?;
    if let Some((name, after)) = named
        .strip_prefix('"')
        .and_then(|quoted| quoted.split_once('"'))
    {
        return Some((name, without, after));
    }
    let end = named.find(char::is_whitespace).unwrap_or(named.len());
    (end > 0).then(|| (&named[..end], without, &named[end..]))
}

/// The condition that an album or track has, itself or from its album, a tag with one of these keys.
fn tagged(
    connection: &Connection,
    copy: i64,
    keys: &[String],
    parameters: &mut Vec<Value>,
) -> Result<String> {
    let mut statement = connection.prepare_cached(
        "SELECT entity.id, json_extract(entity.value, '$.name') FROM item
         CROSS JOIN entity USING (n) WHERE item.copy = ?1 AND item.type = 'tag'",
    )?;
    let ids = statement
        .query_map([copy], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<(String, String)>>>()?
        .into_iter()
        .filter(|(_, name)| keys.contains(&tag_name_key(name)))
        .map(|(id, _)| id)
        .collect::<Vec<_>>();
    parameters.push(serde_json::to_string(&ids)?.into());
    let among = format!(
        "tagged.tag IN (SELECT value FROM json_each(?{}))",
        parameters.len()
    );
    Ok(format!(
        "(EXISTS (SELECT 1 FROM tagged WHERE tagged.owner = searched.n AND {among})
          OR EXISTS (SELECT 1 FROM item
            CROSS JOIN entity ON entity.copy = ?1 AND entity.id = item.owner
            CROSS JOIN tagged ON tagged.owner = entity.n
            WHERE item.n = searched.n AND {among}))"
    ))
}

/// Finds what matches a query among all kinds; nothing for an empty one.
pub fn search(connection: &Connection, copy: i64, query: &str) -> Result<Vec<Match>> {
    let Query {
        text,
        with,
        without,
    } = Query::parse(query);
    let by_tag = !with.is_empty() || !without.is_empty();
    if text.is_empty() && !by_tag {
        return Ok(Vec::new());
    }
    let mut matcher = TextMatcher::new(&text);
    let mut parameters = vec![Value::from(copy)];
    let mut conditions = vec![narrowing(matcher.needle(), &mut parameters)];
    for key in with {
        conditions.push(tagged(connection, copy, &[key], &mut parameters)?);
    }
    if !without.is_empty() {
        let has = tagged(connection, copy, &without, &mut parameters)?;
        conditions.push(format!("NOT {has}"));
    }
    if by_tag {
        // Artists and playlists have no tags.
        conditions.push(
            "(SELECT type FROM item WHERE item.n = searched.n) IN ('album', 'track')".to_owned(),
        );
    }
    let narrowed = conditions.join(" AND ");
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_tag_filters_out_of_a_query() {
        let query = |text: &str, with: &[&str], without: &[&str]| Query {
            text: text.to_owned(),
            with: with.iter().map(|&each| each.to_owned()).collect(),
            without: without.iter().map(|&each| each.to_owned()).collect(),
        };
        for (written, parsed) in [
            ("  rain   song ", query("rain song", &[], &[])),
            ("rain tag:Live song", query("rain song", &["live"], &[])),
            (
                r#"TAG:"Two Words" -tag:ＪＰＯＰ"#,
                query("", &["two words"], &["jpop"]),
            ),
            ("mytag:live tag: x", query("mytag:live tag: x", &[], &[])),
            (r#"tag:"open"#, query("", &["\"open"], &[])),
            (r#"tag:"" rain"#, query("rain", &[], &[])),
        ] {
            assert_eq!(Query::parse(written), parsed, "{written}");
        }
    }
}
