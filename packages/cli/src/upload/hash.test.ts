import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { expect, it } from "vite-plus/test";

import { hashTracks, type PcmHasher } from "./hash.ts";

const cue = (file: string) =>
  `FILE "${file}" WAVE
  TRACK 01 AUDIO
    TITLE "One"
    INDEX 01 00:02:00
  TRACK 02 AUDIO
    TITLE "Two"
    INDEX 00 00:09:00
    INDEX 01 00:10:00
`;

async function folder(files: Record<string, string>) {
  const directory = await mkdtemp(join(tmpdir(), "streamist-hash-"));
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(directory, name), content);
  }
  return directory;
}

/** "Hashes" a file as its name and range, so that the results show what was asked for. */
const hasher =
  (embeddedCue?: string): PcmHasher =>
  async (path, ranges) => ({
    audio_info: { codec: "flac", lossless: true },
    ...(embeddedCue ? { embedded_cue: Buffer.from(embeddedCue).toString("base64") } : {}),
    pcm_sha256: ranges?.map(
      ({ startFrame, endFrame }) =>
        `${basename(path)} ${String(startFrame)}-${String(endFrame ?? "")}`,
    ) ?? [basename(path)],
  });

const summary = (tracks: Awaited<ReturnType<typeof hashTracks>>) =>
  tracks.map(({ trackNumber, title, pcmSha256 }) => [trackNumber, title, pcmSha256]);

it("cuts audio into the tracks of its CUE sheet, with the lead-in in the first", async () => {
  const directory = await folder({ "disc.cue": cue("disc.wav"), "disc.flac": "audio" });
  const split = [
    [1, "One", "disc.flac 0-750"],
    [2, "Two", "disc.flac 750-"],
  ];
  expect(summary(await hashTracks(directory, hasher()))).toEqual(split);
  expect(summary(await hashTracks(join(directory, "disc.cue"), hasher()))).toEqual(split);
  // Naming the audio itself hashes it whole, as importing it would make one track.
  expect(summary(await hashTracks(join(directory, "disc.flac"), hasher()))).toEqual([
    [null, null, "disc.flac"],
  ]);
});

it("hashes loose audio files alongside a CUE sheet as whole files", async () => {
  const directory = await folder({
    "bonus.flac": "audio",
    "disc.cue": cue("disc.wav"),
    "disc.flac": "audio",
  });
  expect(summary(await hashTracks(directory, hasher()))).toEqual([
    [1, "One", "disc.flac 0-750"],
    [2, "Two", "disc.flac 750-"],
    [null, null, "bonus.flac"],
  ]);
});

it("follows an embedded CUE sheet unless told to ignore it", async () => {
  const directory = await folder({ "disc.flac": "audio" });
  expect(summary(await hashTracks(directory, hasher(cue("other.wav"))))).toEqual([
    [1, "One", "disc.flac 0-750"],
    [2, "Two", "disc.flac 750-"],
  ]);
  expect(
    summary(await hashTracks(directory, hasher(cue("other.wav")), { ignoreEmbeddedCue: true })),
  ).toEqual([[null, null, "disc.flac"]]);
});

it("names the file that failed", async () => {
  const directory = await folder({ "1.flac": "audio" });
  await expect(hashTracks(directory, () => Promise.reject(new Error("corrupt")))).rejects.toThrow(
    "Cannot hash 1.flac: corrupt",
  );
});
