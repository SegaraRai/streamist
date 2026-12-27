import { extensionForFormat } from "../media/media-types.ts";
import type { TransformCommand } from "./media.ts";

type PlannedArtifact = TransformCommand["artifacts"][number];

/**
 * Computes a 128-bit non-cryptographic hash (cyrb128) as four 32-bit lanes.
 * Used only to derive distinct deterministic IDs within a single randomly-ID'd job item.
 */
function hash128(text: string): [number, number, number, number] {
  let [h1, h2, h3, h4] = [1_779_033_703, 3_144_134_277, 1_013_904_242, 2_773_480_762];
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = h2 ^ Math.imul(h1 ^ code, 597_399_067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2_869_860_233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951_274_213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2_716_044_179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597_399_067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2_869_860_233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951_274_213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2_716_044_179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/**
 * Derives a deterministic UUIDv7 from `itemId` (reusing its timestamp prefix) and `name`.
 * Allows planning embedded picture slots without persisting pre-allocated IDs.
 */
function derivedId(itemId: string, name: string): string {
  const hex = hash128(`${itemId}/${name}`)
    .map((lane) => lane.toString(16).padStart(8, "0"))
    .join("");
  const variant = ((Number.parseInt(hex[15]!, 16) & 0x3) | 0x8).toString(16);
  return [
    itemId.slice(0, 8),
    itemId.slice(9, 13),
    `7${hex.slice(0, 3)}`,
    `${variant}${hex.slice(3, 6)}`,
    hex.slice(6, 18),
  ].join("-");
}

/** Builds the planned original and rendition artifacts for a single embedded picture slot. */
export function embeddedPicturePlan(command: TransformCommand, picture: number) {
  const settings = command.embeddedPictures;
  if (!settings || picture < 0 || picture >= settings.limit) {
    return null;
  }
  const id = (name: string) => derivedId(command.itemId, `picture/${String(picture)}/${name}`);
  const imageId = id("image");
  const sourceFileId = id("source");
  // Store the extracted picture as its own source file alongside the audio source object.
  const original: PlannedArtifact = {
    artifactId: id("original") as PlannedArtifact["artifactId"],
    variantId: id("original-variant") as PlannedArtifact["variantId"],
    destinationObjectKey: command.sourceObjectKey.replace(/[^/]+$/u, sourceFileId),
    optional: true,
    spec: {
      kind: "picture",
      picture,
    },
  };
  const renditions: PlannedArtifact[] = settings.widths.map((width) => ({
    artifactId: id(String(width)) as PlannedArtifact["artifactId"],
    variantId: id(`${String(width)}-variant`) as PlannedArtifact["variantId"],
    destinationObjectKey: `users/${command.userId}/images/${imageId}/${String(width)}.${extensionForFormat(settings.format)}`,
    optional: true,
    spec: {
      kind: "image",
      format: settings.format,
      source: "embedded_artwork",
      picture,
      fit: "inside",
      width,
      height: width,
      quality: settings.quality,
    },
  }));
  return {
    picture,
    imageId,
    sourceFileId,
    original,
    renditions,
  };
}

/** Returns planned artifact sets for all embedded picture slots configured on `command`. */
export function embeddedPicturePlans(command: TransformCommand) {
  return Array.from({ length: command.embeddedPictures?.limit ?? 0 }, (_, picture) =>
    embeddedPicturePlan(command, picture)!,
  );
}

/**
 * Returns all artifacts a transcoder may produce for `command`, including optional artifacts for
 * each configured embedded picture slot.
 */
export function plannedArtifacts(command: TransformCommand): PlannedArtifact[] {
  return [
    ...command.artifacts,
    ...embeddedPicturePlans(command).flatMap(({ original, renditions }) => [
      original,
      ...renditions,
    ]),
  ];
}
