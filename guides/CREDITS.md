---
summary: How to credit featured artists, voice actors, group members and affiliations, and how to clean up combined artist names.
---

# Crediting artists

A recommended convention for entering credits, intended for both users and agents editing a library.
The first section describes how Streamist stores and displays credits. The remaining sections are
conventions that Streamist does not enforce; individual libraries may follow different ones. Before
editing an existing library, check how its credits are formatted and follow the owner's preferences
where they differ from this guide.

All names in the examples are fictional.

## How credits work

An album or a track has one ordered list of credits. Each credit has these fields:

| Field         | Meaning                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------- |
| `artistId`    | Target artist ID; the album or track appears on this artist's page.                                |
| `role`        | Artist's role; determines where the credit is displayed.                                           |
| `creditedAs`  | Display name override as printed on the release, shown instead of the artist's canonical name.     |
| `leadingJoin` | Separator text placed before this credit when following another, such as `" & "` or `" feat. "`.   |
| `roleLabel`   | Custom role label as printed on the release, such as `Strings arrangement` (`role` classifies it). |

- **The artist line** ("A & B feat. C") displays `primary` and `featured` credits in order. All
  other roles are listed separately, grouped by role.
- **The first `primary` credit** is the main artist under which an album or track is filed.
- **`primary`, `featured`, and `vocalist` credits** count as performing credits: the track is listed
  and playable on the artist's page. Other roles are listed under non-performing credits.
- **`leadingJoin` is preserved verbatim**, including whitespace. The first displayed credit ignores
  its own `leadingJoin`. When null, the default is `" feat. "` before the first featured artist and
  `", "` otherwise.
- **Updates replace the entire credit list.** Read the current credits first and send the complete
  list back, including unchanged fields.

## Recommended convention

1. **Create a separate artist entry for each person, character, or group.** Do not create a single
   artist entry for combined names such as "Aoi Minase & Ren Tachikawa".
2. **Preserve the printed artist line.** Put name variations in `creditedAs` and separators in
   `leadingJoin` so the displayed line matches the release while each name links to its own artist.
3. **Do not split off parenthetical text.** Keep it in the `creditedAs` field of the artist it
   describes. If it applies to multiple artists, keep it on the last one.
4. **Credit singers not listed as separate artists in the artist line as `vocalist`.** This includes
   a character's voice actor and a group's featured singer shown in parentheses. Specify the detail
   in `roleLabel`, such as `CV`, or `as Hinata` when multiple characters sing.
5. **Do not guess.** Parentheses may indicate a voice actor, group member, affiliation, or alternate
   name of the same person. Verify against the booklet or another reliable source, and leave the
   credit unchanged if it remains unclear.

### Examples

**Featured artist:** `Lumen Works feat.Mio Asakura`

| Artist      | Role       | `leadingJoin` |
| ----------- | ---------- | ------------- |
| Lumen Works | `primary`  |               |
| Mio Asakura | `featured` | `" feat."`    |

The release prints no space after "feat.", so `leadingJoin` omits the trailing space as well.

**Character and voice actor:** `Hinata Kazami (CV. Yui Shiraishi)`

| Artist        | Role       | `creditedAs`                        | `roleLabel` |
| ------------- | ---------- | ----------------------------------- | ----------- |
| Hinata Kazami | `primary`  | `Hinata Kazami (CV. Yui Shiraishi)` |             |
| Yui Shiraishi | `vocalist` |                                     | `CV`        |

Credit formats (and occasionally voice actors) vary across releases, so keep the `CV.` notation on
the credit rather than in the character's artist name.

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

`creditedAs` reproduces the printed text; the `vocalist` credits map each singer to their character.

**Singer of a group:** `Prism Arc (Mio Asakura)`

| Artist      | Role       | `creditedAs`              | `roleLabel` |
| ----------- | ---------- | ------------------------- | ----------- |
| Prism Arc   | `primary`  | `Prism Arc (Mio Asakura)` |             |
| Mio Asakura | `vocalist` |                           |             |

**Affiliation:** `Kei Tsukishiro (Lumen Works)` as the composer

| Artist         | Role       | `creditedAs`                   | `roleLabel`   |
| -------------- | ---------- | ------------------------------ | ------------- |
| Kei Tsukishiro | `composer` | `Kei Tsukishiro (Lumen Works)` |               |
| Lumen Works    | `other`    |                                | `Affiliation` |

Always credit the individual. Credit the group as well if the library has works under the group's own
name, so that its page also lists what its members made. Use `other` rather than the individual's
role, which would name the group twice, even in the artist line if the individual is `primary`. If
the name only ever appears as an affiliation, such as a company or studio, leave out the second
credit.

## Cleaning up an existing library

- **One artist under multiple spellings:** merge the duplicate entries. Merging preserves each
  spelling as `creditedAs` on moved credits and adds it as an alias so future imports match the same
  artist. Where both entries were credited in the same role, one credit remains.
- **One artist entry containing multiple artists:** split it using **Split** on the artist page,
  `streamist artist split`, or the `preview_artist_split` and `split_artist` agent tools. Credits
  are replaced in place, leaving composers and other credits unchanged.
- **An affiliation in an artist's name, such as "Kei Tsukishiro (Lumen Works)":** if the group should
  be credited as well, split the entry into the individual, with the printed name as `creditedAs`,
  and the group as `other`. The group is then added to composer and similar credits too; the preview
  tells where other roles, such as `vocalist`, are left out. Otherwise merge the entry into the
  individual's own, creating that first if needed. Renaming the entry would lose the printed name.
- **Different spellings of the same combination:** split each entry into the same target artists.
  You do not need to merge them first.
- **Check the preview.** The preview lists any artist lines that will change first; a split that
  follows this guide usually changes none. Neither merges nor splits can be undone.
- **Do not split on every separator.** Characters such as `&`, `×`, and `、` can also be part of a
  single group's name.

Imports do not apply this convention automatically. Importing files tagged with a combined name
creates a combined artist again unless that string is registered as an alias of an existing artist.
