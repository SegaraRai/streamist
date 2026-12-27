---
summary: How to credit featured artists, voice actors, group members and affiliations, and how to clean up combined artist names.
---

# Crediting artists

A recommended way to enter credits, for people and for agents that edit a library. The first
section describes how Streamist treats credits. The rest is a convention: Streamist does not
enforce it, and a library may follow another. Before editing an existing library, look at how its
credits are written and what its owner asked for, and follow that where it differs from this guide.

All names in the examples are fictional.

## How credits work

An album or a track has one ordered list of credits. Each credit has these fields:

| Field         | Meaning                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------- |
| `artistId`    | The artist, whose page lists the album or track.                                          |
| `role`        | What the artist did. It decides where the credit is shown.                                |
| `creditedAs`  | The name to show instead of the artist's own, as printed on this release.                 |
| `leadingJoin` | The text before this credit when it follows another, such as `" & "` or `" feat. "`.      |
| `roleLabel`   | The role in the release's own words, such as `Strings arrangement`. `role` classifies it. |

- **The artist line** ("A & B feat. C") shows the `primary` and `featured` credits in order. All
  other roles are listed separately, grouped by role.
- **The first `primary` credit** is the artist that an album or track is filed under.
- **`primary`, `featured` and `vocalist` credits** count as performing: the track is listed and
  played on the artist's page. Other roles are listed there as credits.
- **`leadingJoin` is kept exactly**, including its spaces. The first credit shown does not use its
  own. When it is null, the default is `" feat. "` before the first featured artist and `", "`
  otherwise.
- **An update replaces the whole list.** Read the current credits first and send all of them back,
  including the fields that do not change.

## Recommended convention

1. **Give each person, character or group an artist of their own.** Do not create an artist for a
   combination such as "Aoi Minase & Ren Tachikawa".
2. **Keep the artist line as printed.** Put variations of a name in `creditedAs` and separators in
   `leadingJoin`, so that the line reads like the release while each name links to its artist.
3. **Do not split off text in parentheses.** Keep it in the `creditedAs` of the artist it describes.
   If it covers several artists, keep it with the last of them.
4. **Credit whoever sings but is not named as an artist of the line as `vocalist`.** This includes
   the voice actor of a character and the singer in a group's parentheses. Say how in `roleLabel`,
   such as `CV`, or `as Hinata` when several characters sing.
5. **Do not guess.** Parentheses may hold a voice actor, a member, an affiliation or another name of
   the same person. Check the booklet or another reliable source, and leave the credit as it is when
   it stays unclear.

### Examples

**Featured artist:** `Lumen Works feat.Mio Asakura`

| Artist      | Role       | `leadingJoin` |
| ----------- | ---------- | ------------- |
| Lumen Works | `primary`  |               |
| Mio Asakura | `featured` | `" feat."`    |

The release prints no space after "feat.", so `leadingJoin` has none either.

**Character and voice actor:** `Hinata Kazami (CV. Yui Shiraishi)`

| Artist        | Role       | `creditedAs`                        | `roleLabel` |
| ------------- | ---------- | ----------------------------------- | ----------- |
| Hinata Kazami | `primary`  | `Hinata Kazami (CV. Yui Shiraishi)` |             |
| Yui Shiraishi | `vocalist` |                                     | `CV`        |

The voice of a character can differ between releases, so it belongs to the credit and not to the
artist.

**Several characters:** `Hinata Kazami (CV. Yui Shiraishi) & Sora Amagi (CV. Nana Kisaragi)`

| Artist        | Role       | `leadingJoin` | `creditedAs`                        | `roleLabel` |
| ------------- | ---------- | ------------- | ----------------------------------- | ----------- |
| Hinata Kazami | `primary`  |               | `Hinata Kazami (CV. Yui Shiraishi)` |             |
| Sora Amagi    | `primary`  | `" & "`       | `Sora Amagi (CV. Nana Kisaragi)`    |             |
| Yui Shiraishi | `vocalist` |               |                                     | `as Hinata` |
| Nana Kisaragi | `vocalist` |               |                                     | `as Sora`   |

**Parentheses that cover several artists:** `Hinata & Sora (Yui Shiraishi, Nana Kisaragi)`

| Artist        | Role       | `leadingJoin` | `creditedAs`                          | `roleLabel` |
| ------------- | ---------- | ------------- | ------------------------------------- | ----------- |
| Hinata Kazami | `primary`  |               | `Hinata`                              |             |
| Sora Amagi    | `primary`  | `" & "`       | `Sora (Yui Shiraishi, Nana Kisaragi)` |             |
| Yui Shiraishi | `vocalist` |               |                                       | `as Hinata` |
| Nana Kisaragi | `vocalist` |               |                                       | `as Sora`   |

`creditedAs` only reproduces the printed text. The `vocalist` credits say who sings as whom.

**Singer of a group:** `Prism Arc (Mio Asakura)`

| Artist      | Role       | `creditedAs`              | `roleLabel` |
| ----------- | ---------- | ------------------------- | ----------- |
| Prism Arc   | `primary`  | `Prism Arc (Mio Asakura)` |             |
| Mio Asakura | `vocalist` |                           |             |

**Affiliation:** `Kei Tsukishiro (Lumen Works)` as the composer

| Artist         | Role       | `creditedAs`                   |
| -------------- | ---------- | ------------------------------ |
| Kei Tsukishiro | `composer` | `Kei Tsukishiro (Lumen Works)` |

The group gets no credit of its own, since only the person is credited.

## Cleaning up an existing library

- **One artist under several spellings:** merge them. The merge keeps each spelling as
  `creditedAs` on the credits it moves and as an alias, so later imports find the same artist.
- **One artist whose name holds several:** split it with **Split** on the artist page,
  `streamist artist split`, or the agent tools `preview_artist_split` and `split_artist`. The credits
  are replaced in place, so composers and other credits stay as they are.
- **Different spellings of the same combination:** split each into the same artists. They need not
  be merged first.
- **Check the preview.** It lists the artist lines that would change first. A split that follows
  this guide usually changes none. Neither a merge nor a split can be undone.
- **Do not split at every separator.** `&`, `×`, `、` and similar characters are also part of the
  names of groups.

Imports do not apply this convention. Importing files tagged with a combined name again creates an
artist of that name again, unless the name is an alias of an existing artist.
