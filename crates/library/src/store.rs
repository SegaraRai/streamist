use std::collections::{HashMap, HashSet};

use rusqlite::Transaction;
use serde::Deserialize;
use streamist_search::{fold_text, is_han, letters_of, name_sort_key};

use crate::{Result, queries::*};

/// Subset of entity fields indexed for querying and search; `PublicLibraryEntity` holds the full schema.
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

/// Fields used to build an item's searchable text index.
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
        let copy = self.copy;
        // Child tables are cleared explicitly instead of relying on row-by-row ON DELETE CASCADE.
        ClearHidden { copy }.run(self.transaction)?;
        ClearSearched { copy }.run(self.transaction)?;
        ClearCredit { copy }.run(self.transaction)?;
        ClearTagged { copy }.run(self.transaction)?;
        ClearEntity { copy }.run(self.transaction)?;
        Ok(())
    }

    /// Applies a server delta (upserted entities and deleted IDs) while preserving any pending local
    /// edits as an overlay.
    pub fn apply<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        // Pending local entities currently shadowing server state.
        let pending = ListPending { copy: self.copy }.run(self.transaction)?;
        self.reveal()?;
        self.write(entities, deleted)?;
        self.hide(
            pending.iter().filter_map(|row| row.value.as_deref()),
            pending
                .iter()
                .filter(|row| row.value.is_none())
                .map(|row| row.id.as_str()),
        )
    }

    /// Diffs stored server entity IDs against the expected IDs, returning `(missing, extra)` while
    /// ignoring pending local edits.
    pub fn compare(&self, ids: &[String]) -> Result<(Vec<String>, Vec<String>)> {
        let mut held: HashSet<String> = ListHeld { copy: self.copy }
            .run(self.transaction)?
            .into_iter()
            .collect();
        let missing = ids.iter().filter(|id| !held.remove(*id)).cloned().collect();
        Ok((missing, held.into_iter().collect()))
    }

    /// Replaces the pending-edits overlay with the given upserted entities and deleted IDs.
    pub fn set_pending<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        self.reveal()?;
        self.hide(entities, deleted)
    }

    /// Clears the pending-edits overlay and restores the underlying server state.
    pub fn reveal(&self) -> Result<()> {
        let hidden = TakeHidden { copy: self.copy }.run(self.transaction)?;
        self.write(
            hidden.iter().filter_map(|row| row.value.as_deref()),
            hidden
                .iter()
                .filter(|row| row.value.is_none())
                .map(|row| row.id.as_str()),
        )
    }

    fn hide<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        let entities: Vec<&str> = entities.into_iter().collect();
        let deleted: Vec<&str> = deleted.into_iter().collect();
        let hide = |id: &str| {
            HideEntity {
                copy: self.copy,
                id,
            }
            .run(self.transaction)
        };
        for value in &entities {
            let entity: Entity<'_> = serde_json::from_str(value)?;
            hide(entity.id)?;
        }
        for id in &deleted {
            hide(id)?;
        }
        self.write(entities, deleted)
    }

    fn write<'v>(
        &self,
        entities: impl IntoIterator<Item = &'v str>,
        deleted: impl IntoIterator<Item = &'v str>,
    ) -> Result<()> {
        for id in deleted {
            DeleteEntity {
                copy: self.copy,
                id,
            }
            .run(self.transaction)?;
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
        let copy = self.copy;
        let known = GetEntityNumber {
            copy,
            id: entity.id,
        }
        .run(self.transaction)?;
        let n = PutEntity {
            n: known,
            copy,
            id: entity.id,
            value,
        }
        .run(self.transaction)?;
        let sort_key = match kind {
            "artist" => entity.sort_name.as_deref().or(entity.name.as_deref()),
            "playlist" => entity.title.as_deref(),
            _ => None,
        }
        .map(name_sort_key);
        let owner = entity.album_id.or(entity.owner.map(|owner| owner.id));
        PutItem {
            n,
            copy,
            r#type: kind,
            id: entity.id,
            owner: owner.as_deref(),
            disc: entity.disc_number,
            number: entity.track_number,
            created: &entity.created_at,
            updated: &entity.updated_at,
            sort_key: sort_key.as_deref(),
        }
        .run(self.transaction)?;
        if known.is_some() {
            DeleteCredits { owner: n }.run(self.transaction)?;
            DeleteTagged { owner: n }.run(self.transaction)?;
            DeleteEntries { playlist: n }.run(self.transaction)?;
        }
        for each in &entity.credits {
            PutCredit {
                copy,
                artist: &each.artist_id,
                owner: n,
                performs: performs(kind, &each.role),
            }
            .run(self.transaction)?;
        }
        for tag in &entity.tag_ids {
            PutTagged {
                copy,
                tag,
                owner: n,
            }
            .run(self.transaction)?;
        }
        for (position, each) in (0..).zip(&entity.entries) {
            InsertEntry {
                playlist: n,
                position,
                track: &each.track_id,
            }
            .run(self.transaction)?;
        }
        Ok(n)
    }

    /// Rebuilds search text entries for the changed items and any items referencing their names.
    fn write_texts(&self, changed: &[i64]) -> Result<()> {
        let shown = ListShownWith {
            copy: self.copy,
            changed: &serde_json::to_string(changed)?,
        }
        .run(self.transaction)?;
        let mut names = Names {
            store: self,
            artists: HashMap::new(),
            albums: HashMap::new(),
        };
        let mut folds: HashMap<String, (String, String)> = HashMap::new();
        for ListShownWithRow { n, r#type: kind } in shown {
            let Some(value) = (GetValue { n }).run(self.transaction)? else {
                continue;
            };
            let named: Named = serde_json::from_str(&value)?;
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
            PutSearched {
                n,
                copy: self.copy,
                folded: &folded,
                letters: &letters,
                readable,
            }
            .run(self.transaction)?;
        }
        Ok(())
    }

    fn named(&self, id: &str) -> Result<Option<Named>> {
        let value = GetEntity {
            copy: self.copy,
            id,
        }
        .run(self.transaction)?;
        Ok(value
            .map(|value| serde_json::from_str(&value))
            .transpose()?)
    }
}

/// Cache of artist and album names reused across multiple items' search texts.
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
