import { expect, it } from "vite-plus/test";

import { parsePoEntries, untranslatedEntries } from "./po.ts";

const catalog = `msgid ""
msgstr ""
"Language: ja\\n"

#: src/a.svelte:1
msgid "Play"
msgstr "再生"

#: src/b.svelte:2
msgid "{total, plural, one {# track} other {# tracks}}"
msgstr ""

msgctxt "verb"
msgid "Long "
"message"
msgstr ""
"長い"
"文"
`;

it("reads the messages of a catalog without its header", () => {
  expect(parsePoEntries(catalog)).toEqual([
    { context: "", id: "Play", translation: "再生" },
    {
      context: "",
      id: "{total, plural, one {# track} other {# tracks}}",
      translation: "",
    },
    { context: "verb", id: "Long message", translation: "長い文" },
  ]);
});

it("finds the messages without a translation", () => {
  expect(untranslatedEntries(catalog).map(({ id }) => id)).toEqual([
    "{total, plural, one {# track} other {# tracks}}",
  ]);
});
