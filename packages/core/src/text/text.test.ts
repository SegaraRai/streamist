import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { InvitationCreateRequestSchema } from "../account/members.ts";
import {
  AccountUpdateRequestSchema,
  GrantRenameRequestSchema,
  PasskeyRenameRequestSchema,
} from "../account/signins.ts";
import { AGENT_TOOLS } from "../agent/agent-tools.ts";
import { CreateUploadRequestSchema } from "../ingest/media.ts";
import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileUpdateRequestSchema,
} from "../library/profiles.ts";
import { LibraryCommandSchema } from "../management/management.ts";
import { PlaybackClientMessageSchema } from "../playback/playback.ts";
import { clipLine, joinInput, lineInput, multiLine, oneLine, textInput } from "./text.ts";

describe("text normalization", () => {
  it("collapses whitespace to a single line and strips invisible control/format characters", () => {
    expect(oneLine("  Track\r\nTitle\t (off  vocal)\u0000 ")).toBe("Track Title (off vocal)");
    expect(oneLine("\ufeffa\u200bb\u00ad\u202ec")).toBe("abc");
    expect(oneLine("\u200b \n")).toBe("");
    expect(oneLine("a\ud800b")).toBe("a\ufffdb");
  });

  it("normalizes combining marks to NFC while preserving kanji variants, full-width spaces, and emoji", () => {
    expect(oneLine("テ\u3099モソンク\u3099 Ame\u0301lie")).toBe(
      "デモソング Am\u00e9lie".normalize("NFC"),
    );
    // Older forms of kanji, a variant of one, a full-width space and joined emoji.
    for (const name of ["\ufa10\ufa19", "葛\u{e0100}城", "見参！　怪盗温羅！", "👨‍👩‍👧"]) {
      expect(oneLine(name)).toBe(name);
    }
  });

  it("preserves line breaks and indentation in multi-line text while stripping control characters", () => {
    expect(multiLine("\r\n  [Verse]\r\n  a  b\t\r\n\r\nc\u0007\n\n")).toBe(
      "[Verse]\n  a  b\t\n\nc",
    );
  });

  it("truncates file-derived text with clipLine and rejects invalid or overlong user input", () => {
    expect(clipLine("a b c", 2)).toBe("a");
    expect(clipLine("🎵🎵🎵", 2)).toBe("🎵🎵");
    expect(lineInput(3).parse(" a\nb ")).toBe("a b");
    for (const refused of ["\u200b", "", "a b c"]) {
      expect(lineInput(3).safeParse(refused).success, refused).toBe(false);
    }
    expect(textInput().parse("a\r\nb\n")).toBe("a\nb");
    expect(joinInput(8).parse("\n feat.\u200b ")).toBe("  feat. ");
  });
});

type Def = z.ZodType["def"] & Record<string, unknown>;

/** Recursively collects all `z.string()` leaf schemas with their dotted field paths. */
function strings(schema: z.ZodType, path: string, found: Map<string, z.ZodType>) {
  const def = schema.def as Def;
  const visit = (inner: unknown, at = path) => {
    strings(inner as z.ZodType, at, found);
  };
  switch (def.type) {
    case "string":
      found.set(path, schema);
      break;
    case "object":
      for (const [key, value] of Object.entries(def.shape as object)) {
        visit(value, `${path}.${key}`);
      }
      break;
    case "array":
      visit(def.element);
      break;
    case "union":
      for (const option of def.options as z.ZodType[]) {
        const type = (option.def as Def).shape as { type?: z.ZodLiteral } | undefined;
        visit(option, type?.type ? `${path}.${String(type.type.value)}` : path);
      }
      break;
    case "intersection":
      visit(def.left);
      visit(def.right);
      break;
    case "pipe":
      visit(def.in);
      break;
    default:
      if (def.innerType) {
        visit(def.innerType);
      }
  }
  return found;
}

/** Field path patterns for non-display identifiers and machine-parsed strings excluded from text tidying. */
const NOT_KEPT_AS_TEXT =
  /\.(?:\w*[iI]d|ids|started|profile|query|sql|cursor|etag|filename|cueFileName|mediaType)$|\.(?:artist\.split|\w*artist_split|split_artist)\.creditedAs$/u;

it("normalizes every user-facing text field across all request and agent tool schemas", () => {
  const requests = new Map<string, z.ZodType>([
    ["command", LibraryCommandSchema],
    ["account", AccountUpdateRequestSchema],
    ["passkey", PasskeyRenameRequestSchema],
    ["grant", GrantRenameRequestSchema],
    ["invitation", InvitationCreateRequestSchema],
    ["profile.create", LibraryProfileCreateRequestSchema],
    ["profile.update", LibraryProfileUpdateRequestSchema],
    ["upload", CreateUploadRequestSchema],
    ["playback", PlaybackClientMessageSchema],
    ...Object.entries(AGENT_TOOLS).map(
      ([name, tool]) => [`tool.${name}`, z.object(tool.input)] as const,
    ),
  ]);
  const texts = new Map<string, z.ZodType>();
  for (const [name, schema] of requests) {
    strings(schema, name, texts);
  }
  const untidy = [...texts].filter(([path, schema]) => {
    const { success, data } = z.safeParse(schema, "a\r\nb\u200b");
    // Fields with dedicated format validation (e.g., language tags) reject the probe string.
    return success && !NOT_KEPT_AS_TEXT.test(path) && data !== "a b" && data !== "a\nb";
  });
  expect(untidy.map(([path]) => path)).toEqual([]);
  // Sanity check that the schema walker reaches nested fields.
  expect(texts.has("command.track.update.patch.lyrics")).toBe(true);
  expect(texts.has("command.album.create.credits.leadingJoin")).toBe(true);
  expect(texts.has("command.album.update.patch.discs.title")).toBe(true);
  expect(texts.has("playback.hello.device.name")).toBe(true);
});
