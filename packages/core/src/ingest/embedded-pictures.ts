import { extensionForFormat } from "../media/media-types.ts";
import type { TransformCommand } from "./media.ts";

type PlannedArtifact = TransformCommand["artifacts"][number];

/**
 * Four 32-bit lanes of a string's hash (cyrb128). Not cryptographic: it only spreads the IDs of one
 * job item, whose own ID is random, apart.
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
 * A UUIDv7 that the item and `name` always give: the item's timestamp, then hashed bits. Room for
 * a picture costs nothing to store, because what it would be called is worked out, not kept.
 */
export function derivedId(itemId: string, name: string): string {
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

/** What a command makes of one picture an audio file embeds, if the file has it. */
export function embeddedPicturePlan(command: TransformCommand, picture: number) {
  const settings = command.embeddedPictures;
  if (!settings || picture < 0 || picture >= settings.limit) {
    return null;
  }
  const id = (name: string) => derivedId(command.itemId, `picture/${String(picture)}/${name}`);
  const imageId = id("image");
  const sourceFileId = id("source");
  // The picture is a source file of its own, beside the audio file it was found in.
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

/** Every picture a command has room for. */
export function embeddedPicturePlans(command: TransformCommand) {
  return Array.from({ length: command.embeddedPictures?.limit ?? 0 }, (_, picture) =>
    embeddedPicturePlan(command, picture)!,
  );
}

/**
 * The outputs a transcoder may produce for a command: those it plans, and those of every picture
 * the audio file may embed, which exist only when it does.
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
