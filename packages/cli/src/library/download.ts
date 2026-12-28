import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { Option, type Command } from "@commander-js/extra-typings";
import type { MediaLink } from "@streamist/core/api";
import {
  planMediaDownloads,
  primaryArtistId,
  type MediaDownloadItem,
  type MediaQuality,
  type PublicLibraryEntity,
} from "@streamist/core/library";
import pc from "picocolors";

import { contextOf } from "../shared/context.ts";
import { formatBytes } from "../shared/format.ts";
import { MAX_PARALLEL, intUpTo } from "../shared/options.ts";

const qualityOption = () =>
  new Option("-q, --quality <quality>", "original: the uploaded file; encoded: the transcode")
    .choices(["original", "encoded"] as const)
    .default("original" as const);

/** Replaces characters that are invalid in Windows, macOS or Linux file names. */
export function safeName(value: string): string {
  const cleaned = value
    .replace(/[\p{Cc}<>:"/\\|?*]/gu, "_")
    .replace(/[. ]+$/u, "")
    .trim()
    .slice(0, 180);
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(cleaned)
    ? `_${cleaned}`
    : cleaned || "_";
}

/** Relative output path: Artist/Album/file, with encoded tracks numbered. */
export function targetPath(
  item: MediaDownloadItem,
  link: Pick<MediaLink, "filename">,
  entities: ReadonlyMap<string, PublicLibraryEntity>,
  options: { flat: boolean; quality: MediaQuality },
): string {
  let filename = safeName(link.filename);
  if (item.entityType === "track" && options.quality === "encoded" && item.trackNumber !== null) {
    const number = String(item.trackNumber).padStart(2, "0");
    filename = `${item.discNumber && item.discNumber > 1 ? `${String(item.discNumber)}-` : ""}${number} ${filename}`;
  }
  if (options.flat) {
    return filename;
  }
  const album = item.albumId ? entities.get(item.albumId) : undefined;
  if (album?.entityType !== "album") {
    return filename;
  }
  const artistId = primaryArtistId(album.credits);
  const artist = artistId ? entities.get(artistId) : undefined;
  const artistName = artist?.entityType === "artist" ? artist.name : "Unknown Artist";
  return join(safeName(artistName), safeName(album.title), filename);
}

/** Downloads a URL to a file through a partial file, checking its size when it is known. */
export async function fetchTo(url: string, destination: string, expected: number | null) {
  const response = await fetch(url, {
    redirect: "follow",
  });
  if (!response.ok || !response.body) {
    throw new Error(`Download failed with HTTP ${String(response.status)}`);
  }
  const partial = destination + ".part";
  try {
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>),
      createWriteStream(partial),
    );
    const { size } = await stat(partial);
    if (expected !== null && size !== expected) {
      throw new Error(`Expected ${String(expected)} bytes but received ${String(size)}`);
    }
    await rename(partial, destination);
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

export function registerDownload(program: Command) {
  program
    .command("download")
    .alias("dl")
    .description(
      "Download tracks, images, attachments, or every track of an album, artist or playlist (original by default)",
    )
    .argument("<id...>", "Track, album, artist, playlist, image or attachment IDs")
    .addOption(qualityOption())
    .option("-o, --output <dir>", "Destination directory", ".")
    .option("--artwork", "Also download the artwork of each album or playlist")
    .option(
      "--attachments",
      "Also download the attachments of each album, such as logs and booklets",
    )
    .option(
      "--flat",
      "Write all files directly into the destination directory without subdirectories",
    )
    .option("-f, --force", "Overwrite existing files")
    .option("-j, --jobs <n>", "Parallel downloads", intUpTo(MAX_PARALLEL), 3)
    .option("--dry-run", "List the files without downloading")
    .action(async (ids, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const { entities } = await client.entities(ids, {
        contents: true,
      });
      const plan = planMediaDownloads(entities, {
        ids,
        quality: options.quality,
        includeArtwork: options.artwork ?? false,
        includeAttachments: options.attachments ?? false,
      });
      for (const id of plan.missing) {
        ctx.out.warn(`No ${options.quality} file for ${id}`);
      }
      if (plan.items.length === 0) {
        process.exitCode = 1;
        return;
      }
      const links = await client.mediaLinks(plan.items.map((item) => item.path));
      const byId = new Map(entities.map((entity) => [entity.id, entity]));
      const root = resolve(options.output);
      const files = plan.items.map((item, index) => {
        const link = links[index]!;
        return {
          item,
          link,
          path: join(
            root,
            targetPath(item, link, byId, { flat: options.flat ?? false, quality: options.quality }),
          ),
        };
      });
      if (options.dryRun) {
        ctx.out.data(
          files.map(({ item, link, path }) => ({
            entityType: item.entityType,
            entityId: item.entityId,
            path,
            byteSize: link.byteSize,
          })),
          () =>
            ctx.out.table(files, [
              { header: "SIZE", value: (f) => formatBytes(f.link.byteSize) },
              { header: "PATH", value: (f) => f.path },
            ]),
        );
        return;
      }
      const results: Array<{
        entityId: string;
        path: string;
        status: "downloaded" | "skipped" | "failed";
        error?: string;
      }> = [];
      let done = 0;
      const queue = [...files];
      const worker = async () => {
        for (let file = queue.shift(); file; file = queue.shift()) {
          const label = `[${String(++done)}/${String(files.length)}]`;
          try {
            const existing = await stat(file.path).catch(() => null);
            if (
              existing &&
              !options.force &&
              (file.link.byteSize === null || existing.size === file.link.byteSize)
            ) {
              results.push({ entityId: file.item.entityId, path: file.path, status: "skipped" });
              ctx.out.info(pc.dim(`${label} exists ${file.path}`));
              continue;
            }
            await mkdir(resolve(file.path, ".."), { recursive: true });
            await fetchTo(file.link.url, file.path, file.link.byteSize);
            results.push({ entityId: file.item.entityId, path: file.path, status: "downloaded" });
            ctx.out.info(
              `${pc.green(label)} ${file.path} ${pc.dim(formatBytes(file.link.byteSize))}`,
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            results.push({
              entityId: file.item.entityId,
              path: file.path,
              status: "failed",
              error: message,
            });
            ctx.out.warn(`${label} ${file.path}: ${message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(options.jobs, files.length) }, worker));
      if (ctx.out.json) {
        ctx.out.data({ results, missing: plan.missing });
      }
      if (results.some((result) => result.status === "failed") || plan.missing.length > 0) {
        process.exitCode = 1;
      }
    });

  program
    .command("link")
    .description("Print temporary download URLs (about 15 minutes) without downloading")
    .argument("<id...>", "Track, album, artist, playlist, image or attachment IDs")
    .addOption(qualityOption())
    .option("--artwork", "Also include the artwork of each album or playlist")
    .option(
      "--attachments",
      "Also include the attachments of each album, such as logs and booklets",
    )
    .action(async (ids, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const { entities } = await client.entities(ids, {
        contents: true,
      });
      const plan = planMediaDownloads(entities, {
        ids,
        quality: options.quality,
        includeArtwork: options.artwork ?? false,
        includeAttachments: options.attachments ?? false,
      });
      for (const id of plan.missing) {
        ctx.out.warn(`No ${options.quality} file for ${id}`);
      }
      const links = plan.items.length ? await client.mediaLinks(plan.items.map((i) => i.path)) : [];
      ctx.out.data(
        {
          links: links.map((link, index) => ({ ...link, entityId: plan.items[index]?.entityId })),
          missing: plan.missing,
        },
        () => {
          for (const link of links) {
            process.stdout.write(link.url + "\n");
          }
        },
      );
      if (plan.missing.length > 0) {
        process.exitCode = 1;
      }
    });
}
