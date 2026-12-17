#!/usr/bin/env node

// Writes crates/transcoder/LICENSES.txt, which ships with every copy of the transcoder: the
// licenses of Streamist, of the C libraries under crates/media-sys/vendor, and of every crate the
// binary links on any platform. Needs the codec submodules.
//
//   vp run @streamist/tool-release#licenses write  after a dependency or a vendored library changed
//   vp run @streamist/tool-release#licenses check  fails if the file is out of date

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

interface Package {
  id: string;
  name: string;
  version: string;
  license: string | null;
  repository: string | null;
  source: string | null;
  manifest_path: string;
}

interface Metadata {
  packages: Package[];
  resolve: {
    nodes: {
      id: string;
      deps: {
        pkg: string;
        dep_kinds: {
          kind: string | null;
        }[];
      }[];
    }[];
  };
}

interface Component {
  name: string;
  license: string;
  url: string;
  texts: string[];
}

const ROOT = resolve(import.meta.dirname, "../../../..");
const OUTPUT = join(ROOT, "crates/transcoder/LICENSES.txt");
const VENDOR = join(ROOT, "crates/media-sys/vendor");
const TARGETS = [
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
  "aarch64-apple-darwin",
];
const RULE = "=".repeat(80);
const LICENSE_FILE = /^(?:licen[cs]e|copying|copyright|notice|unlicense)/iu;

const read = (path: string): string =>
  readFileSync(path, "utf8")
    .replaceAll("\r\n", "\n")
    .replace(/[ \t]+$/gmu, "")
    .trim();

/** Crates published without their license text, and where the same text is. */
const MISSING_TEXTS: Record<string, string> = {
  // Published from the same repository.
  "alloc-stdlib": "alloc-no-stdlib",
};

const vendored: Component[] = [
  {
    name: "libopus",
    license: "BSD-3-Clause",
    url: "https://github.com/xiph/opus",
    texts: [read(join(VENDOR, "opus/COPYING"))],
  },
  {
    name: "libsoxr",
    license: "LGPL-2.1-or-later",
    url: "https://sourceforge.net/projects/soxr/",
    texts: [
      read(join(VENDOR, "soxr/LICENCE")),
      read(join(VENDOR, "soxr/COPYING.LGPL")),
      leadingComments(join(VENDOR, "soxr/src/pffft.c")),
    ],
  },
  {
    name: "WavPack",
    license: "BSD-3-Clause",
    url: "https://github.com/dbry/WavPack",
    texts: [read(join(VENDOR, "wavpack/COPYING"))],
  },
  {
    name: "libaom",
    license: "BSD-2-Clause, with parts under other permissive licenses",
    url: "https://aomedia.googlesource.com/aom",
    texts: [
      "LICENSE",
      "PATENTS",
      "third_party/fastfeat/LICENSE",
      "third_party/highway/LICENSE-BSD3",
      "third_party/libyuv/LICENSE",
      "third_party/vector/LICENSE",
      "third_party/x86inc/LICENSE",
    ].map((path) => read(join(VENDOR, "aom", path))),
  },
  {
    name: "libde265",
    license: "LGPL-3.0-or-later",
    url: "https://github.com/strukturag/libde265",
    texts: [read(join(VENDOR, "libde265/COPYING"))],
  },
  {
    name: "libheif",
    license: "LGPL-3.0-or-later",
    url: "https://github.com/strukturag/libheif",
    texts: [read(join(VENDOR, "libheif/COPYING"))],
  },
];

/** The comments before the code, where pffft keeps its license. */
function leadingComments(path: string): string {
  const text = read(path);
  return text.slice(0, text.search(/^#/mu)).trim();
}

/** The license files of a crate, including those of the sources it bundles. */
function licenseFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .filter((entry) => !/\.(?:rs|c|h|py|go|toml|json)$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
}

/** The texts to ship. Where a crate offers MIT as one choice, that is the one taken. */
function cratesTexts(crate: Package): string[] {
  const files = licenseFiles(dirname(crate.manifest_path));
  const choice = !/\bAND\b/u.test(crate.license ?? "") && /\bOR\b|\//u.test(crate.license ?? "");
  const mit = files.filter((path) => /mit[^/\\]*$/iu.test(path));
  return (choice && mit.length > 0 ? mit : files).map(read).filter(Boolean);
}

function crates(): Component[] {
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--format-version=1",
        "--locked",
        ...TARGETS.map((target) => `--filter-platform=${target}`),
      ],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  ) as Metadata;
  const packages = new Map(metadata.packages.map((crate) => [crate.id, crate]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const linked = new Set<string>();
  const visit = (id: string) => {
    if (linked.has(id)) {
      return;
    }
    linked.add(id);
    for (const { pkg, dep_kinds } of nodes.get(id)?.deps ?? []) {
      // Build and development dependencies are not in the binary.
      if (dep_kinds.some(({ kind }) => kind === null)) {
        visit(pkg);
      }
    }
  };
  const transcoder = metadata.packages.find(({ name }) => name === "streamist-transcoder");
  if (!transcoder) {
    throw new Error("The workspace has no streamist-transcoder");
  }
  visit(transcoder.id);

  const external = [...linked]
    .map((id) => packages.get(id))
    .filter((crate) => crate !== undefined)
    .filter(({ source }) => source !== null);
  return external
    .map((crate) => {
      const from = external.find(({ name }) => name === MISSING_TEXTS[crate.name]) ?? crate;
      const texts = cratesTexts(from);
      if (!crate.license || texts.length === 0) {
        throw new Error(`${crate.name} ${crate.version} has no license text; see MISSING_TEXTS`);
      }
      return {
        name: `${crate.name} ${crate.version}`,
        license: crate.license,
        url: crate.repository ?? `https://crates.io/crates/${crate.name}`,
        texts,
      };
    })
    .toSorted((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

function render(): string {
  const ported: Component = {
    name: "streamist-tak and streamist-tta",
    license: "LGPL-2.1-or-later",
    url: "https://github.com/SegaraRai/streamist (crates/tak and crates/tta), ported from FFmpeg",
    texts: [read(join(ROOT, "crates/tak/COPYING"))],
  };
  const components = [ported, ...vendored, ...crates()];
  // Many components share a text word for word, so each text is printed once.
  const texts = new Map<string, { text: string; names: string[] }>();
  for (const { name, texts: own } of components) {
    for (const text of own) {
      const key = text.replace(/\s+/gu, " ");
      const entry = texts.get(key) ?? { text, names: [] };
      if (!entry.names.includes(name)) {
        entry.names.push(name);
      }
      texts.set(key, entry);
    }
  }
  return `${[
    "Licenses of the Streamist transcoder (streamist-transcoder)",
    "",
    "The transcoder is part of Streamist, which is under the MIT License below. The program also",
    "contains the components listed after it, each under its own license.",
    "",
    "Some of them are under the GNU Lesser General Public License and are linked statically. You may",
    "replace them: the complete source of this program, theirs included, and the instructions to",
    "build it are at https://github.com/SegaraRai/streamist under the tag of its version. You may",
    "modify the program for your own use and reverse engineer it to debug such changes.",
    "",
    RULE,
    "",
    read(join(ROOT, "LICENSE")),
    "",
    RULE,
    "Components",
    RULE,
    "",
    ...components.flatMap(({ name, license, url }) => [name, `  ${license}`, `  ${url}`]),
    ...[...texts.values()].flatMap(({ text, names }) => [
      "",
      RULE,
      `License of: ${names.join(", ")}`,
      RULE,
      "",
      text,
    ]),
  ].join("\n")}\n`;
}

const command = process.argv[2];
if (command === "write") {
  writeFileSync(OUTPUT, render());
} else if (command === "check") {
  if (readFileSync(OUTPUT, "utf8").replaceAll("\r\n", "\n") !== render()) {
    throw new Error(
      "crates/transcoder/LICENSES.txt is out of date: run `vp run @streamist/tool-release#licenses write`",
    );
  }
} else {
  throw new Error("Pass write or check");
}
