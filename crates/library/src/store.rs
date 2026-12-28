use std::collections::{HashMap, HashSet};

use rusqlite::{OptionalExtension, Transaction, params};
use serde::Deserialize;
use streamist_search::{fold_text, is_han, letters_of, name_sort_key};

use crate::Result;

/// What is selected and searched by; `PublicLibraryEntity` has the rest.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entity<'a> {
    entity_type: &'a str,
    id: &'a str,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    updated_at: String,
    title: Option<String>,
    name: Option<String>,
    sort_name: Option<String>,
    album_id: Option<String>,
    owner: Option<Owner>,
    disc_number: Option<i64>,
    track_number: Option<i64>,
    #[serde(default)]
    credits: Vec<Credit>,
    #[serde(default)]
    tag_ids: Vec<String>,
    #[serde(default)]
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Owner {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    track_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credit {
    artist_id: String,
    credited_as: Option<String>,
    leading_join: Option<String>,
    role: String,
}

/// What the texts of an item are made of.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Named {
    title: Option<String>,
    name: Option<String>,
    sort_title: Option<String>,
    sort_name: Option<String>,
    release_date: Option<ReleaseDate>,
    album_id: Option<String>,
    #[serde(default)]
    aliases: Vec<String>,
    #[serde(default)]
    credits: Vec<Credit>,
}

#[derive(Deserialize)]
struct ReleaseDate {
    value: String,
}

#[derive(Default)]
struct Artist {
    name: String,
    sort_name: Option<String>,
    aliases: Vec<String>,
}

/// The names of an artist line, such as "A & B feat. C", as `formatArtistCredits` writes them.
fn artist_line(credits: &[(&Credit, &Artist)]) -> String {
    let mut line = String::new();
    let mut previous: Option<&str> = None;
    for (credit, artist) in credits {
        if !matches!(credit.role.as_str(), "primary" | "featured") {
            continue;
        }
        if let Some(previous) = previous {
            let first_featured = credit.role == "featured" && previous != "featured";
            let default = if first_featured { " feat. " } else { ", " };
            line.push_str(credit.leading_join.as_deref().unwrap_or(default));
        }
        line.push_str(credit.credited_as.as_deref().unwrap_or(&artist.name));
        previous = Some(&credit.role);
    }
    line
}

fn performs(kind: &str, role: &str) -> bool {
    role == "primary" || (kind == "track" && matches!(role, "featured" | "vocalist"))
}

/// Writes one copy of a library.
pub struct Store<'a> {
    transaction: &'a Transaction<'a>,
    copy: i64,
}

impl<'a> Store<'a> {
    #[must_use]
    pub fn new(transaction: &'a Transaction<'a>, copy: i64) -> Self {
        Self { transaction, copy }
    }

    pub fn clear(&self) -> Result<()> {
        // Without the rest, which goes by the foreign keys, one row at a time.
        for table in ["hidden", "searched", "credit", "tagged"] {
            self.transaction
                .execute(&format!("DELETE FROM {table} WHERE copy = ?1"), [self.copy])?;
        }
        self.transaction
            .execute("DELETE FROM entity WHERE copy = ?1", [self.copy])?;
        Ok(())
    }

    /// Takes over a change on the server: entities that are new or different, and the IDs of those
    /// that are gone. Edits that wait to be sent stay in front of it.
    pub fn apply<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        let pending = self.pending()?;
        self.reveal()?;
        self.write(entities, deleted)?;
        self.hide(
            pending.iter().filter_map(|(_, value)| value.as_deref()),
            pending
                .iter()
                .filter(|(_, value)| value.is_none())
                .map(|(id, _)| id.as_str()),
        )
    }

    /// Compares what the copy has with the IDs of all that it should have. Returns those it lacks, and
    /// those it has besides. Edits that wait to be sent do not count.
    pub fn compare(&self, ids: &[String]) -> Result<(Vec<String>, Vec<String>)> {
        let mut statement = self.transaction.prepare_cached(
            "SELECT id FROM entity WHERE copy = ?1
               AND id NOT IN (SELECT id FROM hidden WHERE copy = ?1)
             UNION ALL SELECT id FROM hidden WHERE copy = ?1 AND value IS NOT NULL",
        )?;
        let mut held = statement
            .query_map([self.copy], |row| row.get(0))?
            .collect::<rusqlite::Result<HashSet<String>>>()?;
        let missing = ids.iter().filter(|id| !held.remove(*id)).cloned().collect();
        Ok((missing, held.into_iter().collect()))
    }

    /// Shows these entities, and none for these IDs, in place of what the server has, instead of
    /// those given before.
    pub fn set_pending<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        self.reveal()?;
        self.hide(entities, deleted)
    }

    /// What is shown in place of hidden entities.
    fn pending(&self) -> Result<Vec<(String, Option<String>)>> {
        let mut statement = self.transaction.prepare_cached(
            "SELECT hidden.id, entity.value FROM hidden
             LEFT JOIN entity ON entity.copy = hidden.copy AND entity.id = hidden.id
             WHERE hidden.copy = ?1",
        )?;
        let rows = statement.query_map([self.copy], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Shows what the server has again.
    pub fn reveal(&self) -> Result<()> {
        let hidden = self
            .transaction
            .prepare_cached("DELETE FROM hidden WHERE copy = ?1 RETURNING id, value")?
            .query_map([self.copy], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(String, Option<String>)>>>()?;
        self.write(
            hidden.iter().filter_map(|(_, value)| value.as_deref()),
            hidden
                .iter()
                .filter(|(_, value)| value.is_none())
                .map(|(id, _)| id.as_str()),
        )
    }

    fn hide<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        let entities: Vec<&str> = entities.into_iter().collect();
        let deleted: Vec<&str> = deleted.into_iter().collect();
        let mut hide = self.transaction.prepare_cached(
            "INSERT OR IGNORE INTO hidden (copy, id, value)
             VALUES (?1, ?2, (SELECT value FROM entity WHERE copy = ?1 AND id = ?2))",
        )?;
        for value in &entities {
            let entity: Entity<'_> = serde_json::from_str(value)?;
            hide.execute(params![self.copy, entity.id])?;
        }
        for id in &deleted {
            hide.execute(params![self.copy, id])?;
        }
        self.write(entities, deleted)
    }

    fn write<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        let mut delete = self
            .transaction
            .prepare_cached("DELETE FROM entity WHERE copy = ?1 AND id = ?2")?;
        for id in deleted {
            delete.execute(params![self.copy, id])?;
        }
        let mut written = Vec::new();
        for value in entities {
            written.push(self.put(value)?);
        }
        self.write_texts(&written)
    }

    fn put(&self, value: &str) -> Result<i64> {
        let entity: Entity<'_> = serde_json::from_str(value)?;
        let kind = entity.entity_type;
        let known: Option<i64> = self
            .transaction
            .prepare_cached("SELECT n FROM entity WHERE copy = ?1 AND id = ?2")?
            .query_row(params![self.copy, entity.id], |row| row.get(0))
            .optional()?;
        let n: i64 = self
            .transaction
            .prepare_cached(
                "INSERT INTO entity (n, copy, id, value) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (n) DO UPDATE SET value = excluded.value RETURNING n",
            )?
            .query_row(params![known, self.copy, entity.id, value], |row| {
                row.get(0)
            })?;
        let sort_key = match kind {
            "artist" => entity.sort_name.as_deref().or(entity.name.as_deref()),
            "playlist" => entity.title.as_deref(),
            _ => None,
        }
        .map(name_sort_key);
        let owner = entity.album_id.or(entity.owner.map(|owner| owner.id));
        self.transaction
            .prepare_cached(
                "INSERT INTO item (n, copy, type, id, owner, disc, number, created, updated, sort_key)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT (n) DO UPDATE SET owner = excluded.owner, disc = excluded.disc,
                   number = excluded.number, created = excluded.created,
                   updated = excluded.updated, sort_key = excluded.sort_key",
            )?
            .execute(params![
                n,
                self.copy,
                kind,
                entity.id,
                owner,
                entity.disc_number,
                entity.track_number,
                entity.created_at,
                entity.updated_at,
                sort_key
            ])?;
        if known.is_some() {
            for sql in [
                "DELETE FROM credit WHERE owner = ?1",
                "DELETE FROM tagged WHERE owner = ?1",
                "DELETE FROM entry WHERE playlist = ?1",
            ] {
                self.transaction.prepare_cached(sql)?.execute([n])?;
            }
        }
        let mut credit = self.transaction.prepare_cached(
            "INSERT INTO credit (copy, artist, owner, performs) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT DO UPDATE SET performs = MAX(performs, excluded.performs)",
        )?;
        for each in &entity.credits {
            credit.execute(params![
                self.copy,
                each.artist_id,
                n,
                performs(kind, &each.role)
            ])?;
        }
        let mut tag = self.transaction.prepare_cached(
            "INSERT OR IGNORE INTO tagged (copy, tag, owner) VALUES (?1, ?2, ?3)",
        )?;
        for id in &entity.tag_ids {
            tag.execute(params![self.copy, id, n])?;
        }
        let mut entry = self
            .transaction
            .prepare_cached("INSERT INTO entry (playlist, position, track) VALUES (?1, ?2, ?3)")?;
        for (position, each) in entity.entries.iter().enumerate() {
            entry.execute(params![n, position as i64, each.track_id])?;
        }
        Ok(n)
    }

    /// Writes the texts of these items, and of those that show the name of one of them.
    fn write_texts(&self, changed: &[i64]) -> Result<()> {
        let list = serde_json::to_string(changed)?;
        let shown: Vec<(i64, String)> = self
            .transaction
            .prepare_cached(
                "WITH changed AS MATERIALIZED (
                   SELECT item.n, item.type, item.id FROM json_each(?2) CROSS JOIN item ON item.n = value
                 )
                 SELECT n, type FROM changed WHERE type IN ('album', 'artist', 'playlist', 'track')
                 UNION
                 SELECT item.n, item.type FROM changed
                 CROSS JOIN credit ON credit.copy = ?1 AND credit.artist = changed.id
                 CROSS JOIN item ON item.n = credit.owner WHERE changed.type = 'artist'
                 UNION
                 SELECT item.n, item.type FROM changed
                 CROSS JOIN item ON item.copy = ?1 AND item.type = 'track' AND item.owner = changed.id
                 WHERE changed.type = 'album'",
            )?
            .query_map(params![self.copy, list], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut names = Names {
            store: self,
            artists: HashMap::new(),
            albums: HashMap::new(),
        };
        let mut read = self
            .transaction
            .prepare_cached("SELECT value FROM entity WHERE n = ?1")?;
        let mut write = self.transaction.prepare_cached(
            "INSERT OR REPLACE INTO searched (n, copy, folded, letters, readable)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?;
        let mut folds: HashMap<String, (String, String)> = HashMap::new();
        for (n, kind) in shown {
            let named: Named = read.query_row([n], |row| {
                Ok(serde_json::from_str(row.get_ref(0)?.as_str()?))
            })??;
            let (mut folded, mut letters) = (String::new(), String::new());
            for (index, text) in names.texts(&kind, &named)?.into_iter().enumerate() {
                let (fold, letter) = folds.entry(text).or_insert_with_key(|text| {
                    let mut folded = fold_text(text);
                    if folded.contains(['\r', '\n']) {
                        folded = folded.replace(['\r', '\n'], " ");
                    }
                    let letters = letters_of(&folded);
                    (folded, letters)
                });
                if index > 0 {
                    folded.push('\n');
                    letters.push('\n');
                }
                folded.push_str(fold);
                letters.push_str(letter);
            }
            let readable = letters.chars().any(is_han);
            write.execute(params![n, self.copy, folded, letters, readable])?;
        }
        Ok(())
    }

    fn named(&self, id: &str) -> Result<Option<Named>> {
        self.transaction
            .prepare_cached("SELECT value FROM entity WHERE copy = ?1 AND id = ?2")?
            .query_row(params![self.copy, id], |row| {
                Ok(serde_json::from_str(row.get_ref(0)?.as_str()?))
            })
            .optional()?
            .transpose()
            .map_err(Into::into)
    }
}

/// The names that texts repeat.
struct Names<'a> {
    store: &'a Store<'a>,
    artists: HashMap<String, Artist>,
    albums: HashMap<String, String>,
}

impl Names<'_> {
    /// As `trackSearchTexts` and `collectionSearchTexts` list them.
    fn texts(&mut self, kind: &str, named: &Named) -> Result<Vec<String>> {
        for credit in &named.credits {
            if !self.artists.contains_key(&credit.artist_id) {
                let artist = self.store.named(&credit.artist_id)?.map_or_else(
                    || Artist {
                        name: credit.artist_id.clone(),
                        ..Artist::default()
                    },
                    |artist| Artist {
                        name: artist.name.unwrap_or_default(),
                        sort_name: artist.sort_name,
                        aliases: artist.aliases,
                    },
                );
                self.artists.insert(credit.artist_id.clone(), artist);
            }
        }
        let credits: Vec<_> = named
            .credits
            .iter()
            .map(|credit| (credit, &self.artists[&credit.artist_id]))
            .collect();
        let mut texts = vec![
            named.title.clone().or_else(|| named.name.clone()),
            Some(artist_line(&credits)),
        ];
        if kind == "track" {
            if let Some(id) = &named.album_id {
                if !self.albums.contains_key(id) {
                    let album = self.store.named(id)?.and_then(|album| album.title);
                    self.albums.insert(id.clone(), album.unwrap_or_default());
                }
                texts.push(self.albums.get(id).cloned());
            }
        } else if let Some(date) = &named.release_date {
            texts.push(date.value.get(..4).map(str::to_owned));
        }
        texts.push(named.sort_title.clone());
        texts.push(named.sort_name.clone());
        texts.extend(named.aliases.iter().cloned().map(Some));
        for (credit, artist) in credits {
            texts.push(Some(artist.name.clone()));
            texts.push(credit.credited_as.clone());
            texts.push(artist.sort_name.clone());
            texts.extend(artist.aliases.iter().cloned().map(Some));
        }
        let mut seen = HashSet::new();
        Ok(texts
            .into_iter()
            .flatten()
            .filter(|text| !text.is_empty() && seen.insert(text.clone()))
            .collect())
    }
}
