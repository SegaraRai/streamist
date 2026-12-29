# Data for Japanese search

Both `packages/core` and `crates/search`, which the native apps search with, read these files.

| File                              | Each entry                                                          |
| --------------------------------- | ------------------------------------------------------------------- |
| `generated/kanji-by-reading.json` | A reading in hiragana, and the kanji that have it                   |
| `generated/kanji-variants.json`   | A common kanji, and its other forms                                 |
| `more-kanji-by-reading.json`      | Readings that `generated/` lacks                                    |
| `more-kanji-variants.json`        | Variants, mostly in names, that `generated/` lacks                  |
| `word-readings.json`              | A common word that is not read as its kanji are, and how it is read |

Omit words from `word-readings.json` whose readings are already matched by their individual kanji,
as well as rare names and title-specific readings—use `sortName` and `sortTitle` for those.

`vp run @streamist/tool-search#kanji-readings` writes `generated/` from the single kanji data of
[Mozc](https://github.com/google/mozc), Copyright 2010-2018, Google Inc., under the
[BSD 3-Clause License](../../../../../tools/release/licenses/mozc.txt). Do not edit it by hand.
