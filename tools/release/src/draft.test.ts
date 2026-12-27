import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { test } from "vite-plus/test";

import {
  changelogAnchor,
  compareVersions,
  parseLedger,
  previousReleaseTag,
  releaseSections,
  renderDraft,
} from "./draft.ts";

test("versions sort by semantic version precedence", () => {
  const versions = ["1.0.0", "0.10.0", "1.0.0-rc.1", "0.2.0", "1.0.0-alpha", "1.0.0-rc.0"];
  assert.deepEqual(versions.toSorted(compareVersions), [
    "0.2.0",
    "0.10.0",
    "1.0.0-alpha",
    "1.0.0-rc.0",
    "1.0.0-rc.1",
    "1.0.0",
  ]);
});

test("the previous release is the highest release tag below the version", () => {
  const tags = ["v0.1.0", "v0.3.0", "v0.5.0", "native-1", "v0.4.1"];
  assert.equal(previousReleaseTag(tags, "0.4.1"), "v0.3.0");
  assert.equal(previousReleaseTag(tags, "0.1.0"), undefined);
});

test("selects ledger sections after the previous release with the CLI first", () => {
  const ledger = [
    '"@streamist/web@0.3.0":',
    "  dir: apps/web",
    "  intents:",
    "    - shuffle-queue",
    '"@streamist/cli@0.2.0":',
    "  dir: packages/cli",
    "  intents:",
    "    - old-change",
    '"@streamist/cli@0.3.0":',
    "  dir: packages/cli",
    "  intents:",
    "    - standalone-cli",
    "",
  ].join("\n");
  assert.deepEqual(releaseSections(parseLedger(ledger), "0.3.0", "0.2.0"), [
    { name: "@streamist/cli", version: "0.3.0", dir: "packages/cli" },
    { name: "@streamist/web", version: "0.3.0", dir: "apps/web" },
  ]);
  assert.throws(() => parseLedger('"@streamist/cli@0.1.0":\n  intents: []\n'), /has no dir/u);
});

test("strips dots from version numbers in changelog anchors", () => {
  assert.equal(changelogAnchor("1.0.0-RC.1"), "100-rc1");
});

test("renders the draft with agent prompt, instructions, and changelog links", () => {
  const body = renderDraft({
    repository: "owner/streamist",
    commit: "abc123",
    version: "0.3.0",
    previousTag: "v0.2.0",
    sections: [{ name: "@streamist/cli", version: "0.3.0", dir: "packages/cli" }],
    prompt: readFileSync(resolve(import.meta.dirname, "release-notes-prompt.md"), "utf8"),
  });
  assert.match(body, /gh release edit v0\.3\.0 --repo owner\/streamist --draft=false/u);
  assert.match(body, /git push origin abc123:refs\/heads\/stable/u);
  const comment = body.slice(body.indexOf("<!--") + 4, body.indexOf("-->"));
  assert.match(comment, /Streamist v0\.3\.0/u);
  assert.match(comment, /Users upgrade from v0\.2\.0/u);
  assert.doesNotMatch(comment, /\{\{|--/u);
  assert.match(
    body,
    /## Changelogs\n\n- \[`@streamist\/cli` 0\.3\.0\]\(https:\/\/github\.com\/owner\/streamist\/blob\/abc123\/packages\/cli\/CHANGELOG\.md#030\)/u,
  );
});

test("does not update the stable branch for prereleases", () => {
  const body = renderDraft({
    repository: "owner/streamist",
    commit: "abc123",
    version: "0.3.0-rc.1",
    previousTag: "v0.2.0",
    sections: [],
    prompt: "",
  });
  assert.match(body, /--draft=false/u);
  assert.doesNotMatch(body, /refs\/heads\/stable/u);
});

test("rejects instruction templates containing a double hyphen", () => {
  assert.throws(
    () =>
      renderDraft({
        repository: "o/r",
        commit: "c",
        version: "1.0.0",
        previousTag: undefined,
        sections: [],
        prompt: "use --flag",
      }),
    /must not contain/u,
  );
});
