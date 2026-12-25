import { describe, expect, it } from "vite-plus/test";

import { groupUploadSelection } from "./upload-groups.ts";

describe("folder imports", () => {
  const file = (path: string) => ({ name: path.split("/").at(-1)!, webkitRelativePath: path });
  it("isolates same-named files and skips unrelated directories and hidden files", () => {
    const a = file("Music/A/CD.flac"),
      b = file("Music/B/CD.flac"),
      cover = file("Music/B/cover.jpg");
    expect(
      groupUploadSelection([
        a,
        b,
        cover,
        file("Music/A/.secret.txt"),
        file("Music/A/movie.iso"),
        file("Music/Scans/cover.jpg"),
      ]),
    ).toEqual([[a], [b, cover]]);
  });

  it("recognizes lossless audio, artwork and notes without browser MIME types", () => {
    const files = ["disc.TAK", "cover.JXL", "notes.LOG", "disc.lrc"].map((name) =>
      file("CD/" + name),
    );
    expect(groupUploadSelection([...files, file("CD/random.bin")])).toEqual([files]);
  });

  it("keeps a flat manual selection together", () => {
    const files = [file("1.flac"), file("2.flac")];
    expect(groupUploadSelection(files)).toEqual([files]);
  });
});
