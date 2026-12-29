//! Matches `ListOrder` and `sortAlbums` in `packages/core`.

use std::cmp::Ordering;

use serde::{Serialize, Serializer};
use streamist_search::name_sort_key;

use crate::Kind;

/// The order of a list. A leading `-` in its name turns the usual direction around.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Order {
    key: Key,
    reversed: bool,
}

/// What lists can be sorted by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Key {
    Added,
    Recent,
    Title,
    Artist,
    Released,
}

/// What a list of a kind is sorted by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    /// The default order of the kind.
    Default,
    /// The last change.
    Recent,
    Album(AlbumOrder),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlbumOrder {
    Title,
    Artist,
    Released,
}

impl Order {
    #[must_use]
    pub fn named(name: &str) -> Option<Self> {
        let (key, reversed) = match name.strip_prefix('-') {
            Some(key) => (key, true),
            None => (name, false),
        };
        let key = match key {
            "added" => Key::Added,
            "recent" => Key::Recent,
            "title" => Key::Title,
            "artist" => Key::Artist,
            "released" => Key::Released,
            _ => return None,
        };
        Some(Self { key, reversed })
    }

    /// Resolves the order asked for a list of `kind` and whether it is reversed. The default order
    /// of the kind also stands in for an order that the kind does not have.
    pub(crate) fn of(kind: Kind, order: Option<Self>) -> (By, bool) {
        let Some(Self { key, reversed }) = order else {
            return (By::Default, false);
        };
        let by = match (kind, key) {
            (Kind::Album, Key::Added) | (Kind::Playlist, Key::Title) => By::Default,
            (_, Key::Recent) => By::Recent,
            (Kind::Album, Key::Title) => By::Album(AlbumOrder::Title),
            (Kind::Album, Key::Artist) => By::Album(AlbumOrder::Artist),
            (Kind::Album, Key::Released) => By::Album(AlbumOrder::Released),
            _ => return (By::Default, false),
        };
        (by, reversed)
    }
}

impl Serialize for Order {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let key = match self.key {
            Key::Added => "added",
            Key::Recent => "recent",
            Key::Title => "title",
            Key::Artist => "artist",
            Key::Released => "released",
        };
        serializer.collect_str(&format_args!(
            "{}{key}",
            if self.reversed { "-" } else { "" }
        ))
    }
}

/// The fields by which albums are sorted.
pub struct Album {
    pub id: String,
    /// The sort title, or else the title.
    pub title: String,
    /// The sort name, or else the name, of the first primary artist.
    pub artist: String,
    /// The release date in its precision, such as `2001-02`; empty if there is none.
    pub released: String,
    pub created: String,
}

/// Sorts albums by title, by artist, or by release date with the latest first, and returns their
/// IDs. `reversed` turns that around, but not the order of an artist's albums, that of albums which
/// are otherwise equal, or that albums without a release date come last.
pub fn sorted(albums: Vec<Album>, order: AlbumOrder, reversed: bool) -> Vec<String> {
    let turned = |ordering: Ordering| {
        if reversed {
            ordering.reverse()
        } else {
            ordering
        }
    };
    let mut keyed: Vec<_> = albums
        .into_iter()
        .map(|album| {
            let name = match order {
                AlbumOrder::Title => name_sort_key(&album.title),
                AlbumOrder::Artist => name_sort_key(&album.artist),
                AlbumOrder::Released => String::new(),
            };
            (name, album)
        })
        .collect();
    keyed.sort_by(|(left_name, left), (right_name, right)| {
        let released = || match order {
            AlbumOrder::Title => Ordering::Equal,
            AlbumOrder::Artist => right.released.cmp(&left.released),
            AlbumOrder::Released => left
                .released
                .is_empty()
                .cmp(&right.released.is_empty())
                .then_with(|| turned(right.released.cmp(&left.released))),
        };
        turned(left_name.cmp(right_name))
            .then_with(released)
            .then_with(|| right.created.cmp(&left.created))
            .then_with(|| right.id.cmp(&left.id))
    });
    keyed.into_iter().map(|(_, album)| album.id).collect()
}
