#!/usr/bin/env node

// Writes the license files that ship with Streamist, each with the license of Streamist and of
// every library in that program (`FILES` below): the transcoder, the web app, the native apps and
// the CLI. The transcoder's needs the codec submodules.
//
//   vp run @streamist/tool-release#licenses write          after a dependency changed
//   vp run @streamist/tool-release#licenses check [NAME…]  fails if a file is out of date

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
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
const VENDOR = join(ROOT, "crates/media-sys/vendor");
/** License texts omitted from published packages, fetched from their upstream repositories. */
const TEXTS = join(import.meta.dirname, "../../licenses");
const RULE = "=".repeat(80);
const LICENSE_FILE = /^(?:licen[cs]e|copying|copyright|notice|unlicense)/iu;

const read = (path: string): string =>
  readFileSync(path, "utf8")
    .replaceAll("\r\n", "\n")
    .replace(/[ \t]+$/gmu, "")
    .trim();

/** Packages published without a license file, mapped to a sibling package or a file in `TEXTS`. */
const MISSING_TEXTS: Record<string, string> = {
  "alloc-stdlib": "alloc-no-stdlib",
  "rquickjs-core": "rquickjs",
  selectors: "cssparser",
  "webview2-com": "webview2-rs.txt",
  "webview2-com-macros": "webview2-rs.txt",
  "webview2-com-sys": "webview2-rs.txt",
  "@iconify-json/lucide": "lucide.txt",
};

/** Kanji reading data used by Japanese search (see `tools/search`). */
const mozc = (): Component => ({
  name: "Mozc (single kanji data)",
  license: "BSD-3-Clause",
  url: "https://github.com/google/mozc",
  texts: [read(join(TEXTS, "mozc.txt"))],
});

/** The Japanese font, whose files are in the repository rather than in a package. */
const genInterface = (): Component => ({
  name: "Gen Interface JP",
  license: "OFL-1.1",
  url: "https://github.com/yamatoiizuka/gen-interface-jp",
  texts: [read(join(ROOT, "apps/web/src/lib/fonts/gen-interface-jp/OFL.txt"))],
});

/** A crate with the unmodified Apache License, for those that offer it without a copy. */
const APACHE = "sync_wrapper";

const vendored = (): Component[] => [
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

/** Extracts the leading license comment block (used by pffft). */
function leadingComments(path: string): string {
  const text = read(path);
  return text.slice(0, text.search(/^#/mu)).trim();
}

/** The license files of a crate, including those of the sources it bundles. */
function licenseFiles(directory: string): string[] {
  return (
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
      .filter((entry) => !/\.(?:rs|c|h|py|go|toml|json)$/u.test(entry.name))
      // Forward slashes, so that the order is the same on every system.
      .map((entry) => join(entry.parentPath, entry.name).replaceAll("\\", "/"))
      .toSorted()
  );
}

/** Selects license texts to ship, preferring MIT when dual-licensed. */
function packageTexts(directory: string, license: string | null): string[] {
  const files = licenseFiles(directory);
  const choice = !/\bAND\b/u.test(license ?? "") && /\bOR\b|\//u.test(license ?? "");
  const mit = files.filter((path) => /mit[^/]*$/iu.test(path));
  return (choice && mit.length > 0 ? mit : files).map(read).filter(Boolean);
}

/** The crates that `root` links on any of `targets`. */
function crates(root: string, targets: string[]): Component[] {
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--format-version=1",
        "--locked",
        ...targets.map((target) => `--filter-platform=${target}`),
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
  const program = metadata.packages.find(({ name }) => name === root);
  if (!program) {
    throw new Error(`The workspace has no ${root}`);
  }
  visit(program.id);

  const external = [...linked]
    .map((id) => packages.get(id))
    .filter((crate) => crate !== undefined)
    .filter(({ source }) => source !== null);
  const textsOf = (crate: Package) => packageTexts(dirname(crate.manifest_path), crate.license);
  const named = (wanted: string) => {
    const crate = external.find(({ name }) => name === wanted);
    return crate ? textsOf(crate) : [];
  };
  return external
    .map((crate) => {
      const substitute = MISSING_TEXTS[crate.name];
      const texts = [
        () => textsOf(crate),
        () => (substitute?.endsWith(".txt") ? [read(join(TEXTS, substitute))] : []),
        () => (substitute ? named(substitute) : []),
        () => (/\bApache-2\.0\b/u.test(crate.license ?? "") ? named(APACHE) : []),
      ].reduce<string[]>((found, next) => (found.length > 0 ? found : next()), []);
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

interface NpmManifest {
  version: string;
  license: string;
  homepage?: string;
  repository?: string | { url: string };
}

/**
 * Collects npm packages installed for `owner` (a workspace package), resolving transitive
 * dependencies from nested pnpm `node_modules` directories beside each dependent.
 */
function npmPackages(owner: string, names: string[]): Component[] {
  const directories = new Map<string, string>();
  // The list grows while it is walked: each package found adds the directory of its dependencies.
  const searched = new Set([join(ROOT, owner, "node_modules")]);
  for (const modules of searched) {
    for (const name of names) {
      const path = join(modules, name);
      if (!directories.has(name) && existsSync(path)) {
        directories.set(name, path);
        const real = realpathSync(path);
        searched.add(real.slice(0, real.lastIndexOf("node_modules") + 12));
      }
    }
  }
  return names
    .map((name) => {
      const directory = directories.get(name);
      if (!directory) {
        throw new Error(`${owner} does not install ${name}`);
      }
      const manifest = JSON.parse(
        readFileSync(join(directory, "package.json"), "utf8"),
      ) as NpmManifest;
      const substitute = MISSING_TEXTS[name];
      const texts = substitute
        ? [read(join(TEXTS, substitute))]
        : packageTexts(directory, manifest.license);
      if (texts.length === 0) {
        throw new Error(`${name} has no license text; see MISSING_TEXTS`);
      }
      const { repository } = manifest;
      return {
        name: `${name} ${manifest.version}`,
        license: manifest.license,
        url: (
          (typeof repository === "string" ? repository : repository?.url) ??
          manifest.homepage ??
          `https://www.npmjs.com/package/${name}`
        )
          .replace(/^git\+/u, "")
          .replace(/^(?=[\w-]+\/[\w-]+$)/u, "https://github.com/"),
        texts,
      };
    })
    .toSorted((left, right) => (left.name < right.name ? -1 : 1));
}

/** The libraries of the Android app that Gradle adds. All of them are under the Apache License. */
function androidLibraries(apache: string): Component[] {
  return [
    [
      "AndroidX (Core, AppCompat, WebKit, Browser, Lifecycle and Media3)",
      "https://github.com/androidx",
    ],
    [
      "Material Components for Android",
      "https://github.com/material-components/material-components-android",
    ],
    ["Kotlin and kotlinx.coroutines", "https://github.com/JetBrains/kotlin"],
    ["Guava", "https://github.com/google/guava"],
    ["Jackson", "https://github.com/FasterXML/jackson"],
  ].map(([name, url]) => ({
    name: name!,
    license: "Apache-2.0",
    url: url!,
    texts: [apache],
  }));
}

function render(program: string, notes: string[], components: Component[]): string {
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
    `Licenses of ${program}`,
    "",
    "Streamist is under the MIT License below. The program also contains the components listed after",
    "it, each under its own license.",
    ...notes.flatMap((note) => ["", note]),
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

const webPackages = JSON.parse(
  readFileSync(join(ROOT, "apps/web/config/bundled-packages.json"), "utf8"),
) as { code: string[]; assets: string[]; native: string[] };

const FILES: Record<string, { path: string; contents: () => string }> = {
  transcoder: {
    path: "crates/transcoder/LICENSES.txt",
    contents: () =>
      render(
        "the Streamist transcoder (streamist-transcoder)",
        [
          `Some of them are under the GNU Lesser General Public License and are linked statically. You may
replace them: the complete source of this program, theirs included, and the instructions to
build it are at https://github.com/SegaraRai/streamist under the tag of its version. You may
modify the program for your own use and reverse engineer it to debug such changes.`,
        ],
        [
          {
            name: "streamist-tak and streamist-tta",
            license: "LGPL-2.1-or-later",
            url: "https://github.com/SegaraRai/streamist (crates/tak and crates/tta), ported from FFmpeg",
            texts: [read(join(ROOT, "crates/tak/COPYING"))],
          },
          ...vendored(),
          ...crates("streamist-transcoder", [
            "x86_64-pc-windows-msvc",
            "x86_64-unknown-linux-gnu",
            "aarch64-unknown-linux-gnu",
            "aarch64-apple-darwin",
          ]),
        ],
      ),
  },
  web: {
    path: "apps/web/src/lib/about/licenses-web.txt",
    contents: () =>
      render(
        "the Streamist web app",
        [],
        [
          ...npmPackages("apps/web", [...webPackages.code, ...webPackages.assets]),
          genInterface(),
          mozc(),
        ],
      ),
  },
  native: {
    path: "apps/web/src/lib/about/licenses-native.txt",
    contents: () => {
      const rust = crates("streamist-native", ["x86_64-pc-windows-msvc", "aarch64-linux-android"]);
      const apache = rust.find(({ name }) => name.startsWith(`${APACHE} `))?.texts[0];
      if (!apache) {
        throw new Error(`No Apache License: streamist-native no longer links ${APACHE}`);
      }
      return render(
        "the Streamist app for Windows and Android",
        [
          `On Windows, the program that converts music comes with a list of its own: LICENSES.txt in the
folder of the app.`,
        ],
        [
          ...npmPackages("apps/web", [
            ...webPackages.code,
            ...webPackages.assets,
            ...webPackages.native,
          ]),
          genInterface(),
          mozc(),
          ...androidLibraries(apache),
          {
            name: "Microsoft Edge WebView2 SDK",
            license: "BSD-3-Clause",
            url: "https://www.nuget.org/packages/Microsoft.Web.WebView2",
            texts: [read(join(TEXTS, "webview2-sdk.txt"))],
          },
          ...rust,
        ],
      );
    },
  },
  cli: {
    path: "packages/cli/LICENSES.txt",
    contents: () =>
      render(
        "the Streamist CLI",
        [
          `The standalone archive also contains Node.js and the program that converts music, which come
with lists of their own.`,
        ],
        [
          ...npmPackages("packages/cli", [
            "@commander-js/extra-typings",
            "@napi-rs/keyring",
            "commander",
            "music-metadata",
            "open",
            "picocolors",
            "zod",
            // What `music-metadata` depends on.
            "@borewit/text-codec",
            "@tokenizer/token",
            "ieee754",
            "media-typer",
            "strtok3",
            "token-types",
            "win-guid",
            // What `open` depends on.
            "bundle-name",
            "default-browser",
            "default-browser-id",
            "define-lazy-prop",
            "is-docker",
            "is-in-ssh",
            "is-inside-container",
            "is-wsl",
            "powershell-utils",
            "run-applescript",
            "wsl-utils",
          ]),
          mozc(),
        ],
      ),
  },
};

const [command, ...names] = process.argv.slice(2);
if (command !== "write" && command !== "check") {
  throw new Error("Pass write or check");
}
for (const name of names.length > 0 ? names : Object.keys(FILES)) {
  const file = FILES[name];
  if (!file) {
    throw new Error(`Unknown license file: ${name}`);
  }
  const path = join(ROOT, file.path);
  if (command === "write") {
    writeFileSync(path, file.contents());
  } else if (readFileSync(path, "utf8").replaceAll("\r\n", "\n") !== file.contents()) {
    throw new Error(
      `${file.path} is out of date: run \`vp run @streamist/tool-release#licenses write\``,
    );
  }
}
