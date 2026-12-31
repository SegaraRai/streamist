use std::borrow::Cow;

use serde::Deserialize;

use crate::{Kind, Order};

/// `PART_LIST_LENGTH` of `packages/core`.
pub const LIST_LENGTH: u32 = 96;
/// `LIST_STRETCH_MAX`
const STRETCH_MAX: u32 = 500;

/// Additional related entities to include alongside requested entity IDs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Besides {
    Nothing,
    Names,
    Contents,
    Around,
}

/// Playback context specifying which tracks to queue.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Played {
    Library,
    Artist(String),
    Collection(String),
    Search(String),
}

/// Library API request that can be served from a local replica.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Request {
    /// `GET /library/part`
    Part {
        view: String,
        query: String,
        order: Option<Order>,
    },
    /// `GET /library/list`
    List {
        kinds: Vec<Kind>,
        query: Option<String>,
        collection: Option<String>,
        order: Option<Order>,
        seed: Option<String>,
        before: Option<String>,
        skip_newest: u32,
        offset: u32,
        limit: u32,
    },
    /// `GET /library/track-ids`
    TrackIds {
        of: Played,
        /// Tracks added later are left out.
        started_at: Option<String>,
    },
    /// `POST /library/entities`
    Entities { ids: Vec<String>, besides: Besides },
    /// `POST /library/artists/named`
    ArtistsNamed { names: Vec<String> },
    /// Local-only `POST /library/pending/entities`: fetches base server entities (without pending edits)
    /// and referring entities so pending edits can be recomputed.
    Stored {
        ids: Vec<String>,
        referred: Vec<String>,
    },
    /// `GET /library/similar`
    Similar { kind: Kind, id: String, limit: u32 },
}

#[derive(Deserialize)]
struct Entities {
    ids: Vec<String>,
    #[serde(default)]
    contents: bool,
    #[serde(default)]
    names: bool,
    #[serde(default)]
    around: bool,
}

#[derive(Deserialize)]
struct Stored {
    ids: Vec<String>,
    referred: Vec<String>,
}

#[derive(Deserialize)]
struct Names {
    names: Vec<String>,
}

impl Request {
    /// Parses a request path under `/api`, or returns `None` if it must be handled by the server.
    #[must_use]
    pub fn parse(method: &str, path: &str, query: &str, body: &[u8]) -> Option<Self> {
        let parameters: Vec<(Cow<'_, str>, Cow<'_, str>)> =
            form_urlencoded::parse(query.as_bytes()).collect();
        let get = |name: &str| {
            parameters
                .iter()
                .find(|(each, _)| each == name)
                .map(|(_, value)| value.to_string())
        };
        let number = |name: &str, default: u32| match get(name) {
            Some(value) => value.parse().ok(),
            None => Some(default),
        };
        // The server answers for an order that is not known here.
        let order = || match get("order") {
            Some(name) => Order::named(&name).map(Some),
            None => Some(None),
        };
        match (method, path) {
            ("GET", "/library/part") => Some(Self::Part {
                view: get("view")?,
                query: get("q").unwrap_or_default(),
                order: order()?,
            }),
            ("GET", "/library/list") => Some(Self::List {
                kinds: get("kinds")?
                    .split(',')
                    .map(Kind::named)
                    .collect::<Option<_>>()?,
                query: get("q"),
                collection: get("in"),
                order: order()?,
                seed: get("seed"),
                before: get("before"),
                skip_newest: number("skipNewest", 0)?,
                offset: number("offset", 0)?,
                limit: number("limit", LIST_LENGTH)?.min(STRETCH_MAX),
            }),
            ("GET", "/library/track-ids") => Some(Self::TrackIds {
                of: match get("of")?.as_str() {
                    "library" => Played::Library,
                    "artist" => Played::Artist(get("id")?),
                    "album" | "playlist" => Played::Collection(get("id")?),
                    "search" => Played::Search(get("q")?),
                    _ => return None,
                },
                started_at: get("startedAt"),
            }),
            ("POST", "/library/entities") => {
                let asked: Entities = serde_json::from_slice(body).ok()?;
                Some(Self::Entities {
                    ids: asked.ids,
                    besides: if asked.contents {
                        Besides::Contents
                    } else if asked.names {
                        Besides::Names
                    } else if asked.around {
                        Besides::Around
                    } else {
                        Besides::Nothing
                    },
                })
            }
            ("POST", "/library/artists/named") => {
                let Names { names } = serde_json::from_slice(body).ok()?;
                Some(Self::ArtistsNamed { names })
            }
            ("POST", "/library/pending/entities") => {
                let Stored { ids, referred } = serde_json::from_slice(body).ok()?;
                Some(Self::Stored { ids, referred })
            }
            ("GET", "/library/similar") => Some(Self::Similar {
                kind: Kind::named(&get("kind")?)?,
                id: get("id")?,
                limit: number("limit", 20)?,
            }),
            _ => None,
        }
    }
}
