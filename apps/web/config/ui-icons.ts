import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import type { CollectionLoadContext, CollectionSource } from "@stillwind/plugin-iconify";

type IconifyJSON = Exclude<
  CollectionSource,
  string | ((context: CollectionLoadContext) => unknown)
>;

/**
 * Semantic UI icon set (`ui`): each icon is named by role (e.g. `icon-ui--repeat-one`) and
 * maps to an icon from an installed Iconify collection. Swapping an icon requires only updating
 * its mapping here while components keep the semantic name.
 */
const UI_ICONS = {
  // Playback controls.
  play: "iconaut:play-solid",
  pause: "iconaut:pause-solid",
  previous: "iconaut:skip-back",
  next: "iconaut:skip-forward",
  shuffle: "iconaut:shuffle",
  repeat: "iconaut:repeat",
  "repeat-one": "iconaut:repeat-once",
  "volume-mute": "iconaut:volume-mute",
  "volume-low": "iconaut:volume-low",
  "volume-high": "iconaut:volume",
} as const satisfies Record<string, `${string}:${string}`>;

export type UiIcon = keyof typeof UI_ICONS;

const require = createRequire(import.meta.url);

/** Builds the `ui` icon set from its source Iconify collections and watches those JSON files. */
export function uiIcons(context: CollectionLoadContext): IconifyJSON {
  const sets = new Map<string, IconifyJSON>();
  const icons: IconifyJSON["icons"] = {};
  for (const [name, source] of Object.entries(UI_ICONS)) {
    const [prefix, icon] = source.split(":") as [string, string];
    let set = sets.get(prefix);
    if (!set) {
      const path = require.resolve(`@iconify-json/${prefix}/icons.json`);
      context.watch(path);
      set = JSON.parse(readFileSync(path, "utf8")) as IconifyJSON;
      sets.set(prefix, set);
    }
    const found = set.icons[icon];
    if (!found) {
      throw new Error(`The ui icon "${name}" points at ${source}, which the set does not have.`);
    }
    const width = found.width ?? set.width;
    const height = found.height ?? set.height;
    icons[name] = {
      ...found,
      ...(width !== undefined && { width }),
      ...(height !== undefined && { height }),
    };
  }
  // Emit CSS attribution metadata (name, author, license) for each source icon collection.
  const infos = [...sets.values()].flatMap(({ info }) => (info ? [info] : []));
  const [first] = infos;
  const info = first && {
    ...first,
    name: infos.map(({ name }) => name).join(", "),
    author: {
      name: infos.map(({ author }) => author.name).join(", "),
    },
    license: {
      title: [...new Set(infos.map(({ license }) => license.title))].join(", "),
    },
  };
  return {
    prefix: "ui",
    icons,
    ...(info ? { info } : {}),
  };
}
