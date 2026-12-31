---
summary: Recommended conventions for album, track, and artist metadata, covering editions and discs, sort names, title languages, release dates, tags, genres, and lyrics. Read before editing metadata.
---

# Filling in metadata

Recommended metadata conventions for albums, tracks, and artists, for both users and agents. Each
section first describes how Streamist treats a field, and then recommends how to use it. Streamist
does not enforce the recommendations: follow the library policy and what the library already does
where they differ. For artists' credits, see the credits guide.

All names in the examples are fictional.

## In general

- **Leave a field empty rather than guess.** Take values from the release itself, its booklet or
  another reliable source.
- **Do not repeat what is inherited.** A track without its own title language or release date takes
  the album's, and always has the album's tags. Set a value on the track only where it differs.
- **Keep titles as the release prints them,** including the script, spelling and symbols. Put a
  reading in the sort title, not in the title.
- **Original file tags are preserved.** Streamist stores the raw tags read at import separately from
  editable metadata, so you can compare against them after editing.

## Editions and discs

Each import creates a new album unless configured to add to an existing one. The Import page and
CLI create a separate import per folder and per album found in the file tags. A disc is a number on
each track; the album's `discs` list only adds a title and a catalog number to a disc.

- **Make one album of all discs of a release.** Discs in separate folders or with different album
  titles are imported separately; merge the albums and assign each disc's target disc number. Each
  disc's title and catalog number move with it.
- **Keep different editions as separate albums,** such as an original and its remaster, or a regular
  and a limited edition whose tracks differ. Distinguish them the way the release does, for example
  `Paper Lanterns (2019 Remaster)`.
- **Put a disc's own name in its title** and not in the album's: `Paper Lanterns` with a disc titled
  `Live at Harbor Hall`, not an album `Paper Lanterns Disc 2`.
- **Send all discs when changing one.** An update replaces the whole `discs` list.

## Sort names

`sortTitle` on albums and `sortName` on artists replace the title or name when a list is sorted. An
album sorted by artist uses the sort name of its first primary artist. Search also finds sort names
and artists' aliases. A track's `sortTitle` only helps search, since tracks are listed in album order.

Sorting already ignores upper and lower case, full and half width, and the difference between hiragana
and katakana, and it sorts numbers by value. It does not infer kanji readings or ignore leading
articles such as "The".

- **Set one only where the sorting would be wrong.** Do not copy the title into it.
- **Names in kanji:** enter the reading in kana, such as `みなせ あおい` for `水瀬 葵`. Look the reading
  up: names are often read in unexpected ways.
- **Articles:** `Lanterns, The` for `The Lanterns`, if the user wants them sorted that way.
- **Other names of an artist** belong in `aliases`, which imports also match.

## Title and name languages

`titleLanguage` (albums and tracks) and `nameLanguage` (artists) specify the language in which the
title or name is **written**, not the language of the lyrics. They control Han glyph variants
between Japanese and Chinese and line-breaking behavior.

When omitted, Streamist infers it from the text: kana means Japanese, hangul Korean, and characters
used only in simplified Chinese mean Chinese. For a title that has only kanji, it looks at the other
titles of the album.

- **Leave it empty where the guess is right,** which it is for most titles.
- **Set it when the text is ambiguous,** such as an album whose titles are all in kanji, or titles in
  traditional Chinese (`zh-Hant`), which are never guessed.
- **Set it on the album first.** Set it on a track only when that title is in another language, as on a
  compilation.

## Release dates

A release date has a `precision` of year, month or day. During import, the album inherits the first
release date found in its files, and a track stores its own date only if it differs.

- **Enter only what is known.** For a release known to be from 1999, use `year` precision with
  `1999-01-01` rather than an invented day.
- **Use the date of the edition in the library,** and mention the original release in the album's
  description if it matters.

## Tags and genres

Tags are the user's own labels. Tracks inherit the tags of their album, and an inherited tag cannot be
removed from a single track. `genre` is a single free-text field per track, typically imported from
file tags.

- **Tag the album when the label fits all its tracks,** and the tracks otherwise. If an album's tag
  turns out not to fit every track, move it to the tracks (`move_album_tags_to_tracks`) and remove it
  where it does not belong.
- **List the existing tags before creating one,** and reuse the one that means the same.
- **Send all tags when changing them.** An update of `tagIds` replaces the item's own tags.
- **Do not turn genres into tags, or fill in empty genres, unless the user asks.**

## Lyrics

Lyrics can be plain text or LRC format with line timestamps such as `[01:23.45]` for synchronized
playback. `[offset:500]` shifts all timestamps 500 ms earlier. Word-level timestamps are kept but
not used for display.

- **Prefer LRC when a timed lyrics file exists,** and do not fabricate timestamps.
- **Do not replace timed lyrics with plain text.** Fix the text while preserving timestamps.

## Writing down your preferences

To override any recommendation in this guide, document your preferences in the library policy under
[Settings → Library policy](https://streamist.example.com/settings#policy). Agents read the policy
before editing, and it takes precedence over this guide. For example:

```text
Sort Western artists by family name: "Hart, Evelyn".
Date remasters by the original release, and put the year of the remaster in the description.
Leave genres empty.
```

An agent cannot edit the policy, but it can suggest the wording.
