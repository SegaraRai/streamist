import { expect, it } from "vite-plus/test";

import { mediaSessionArtwork } from "./media-session.ts";

it("selects multiple renditions up to 640px for Web MediaSession", () => {
  expect(
    mediaSessionArtwork({
      id: "img-1",
      width: 4096,
      height: 4096,
      sources: [
        { src: "/media/image/80", width: 80, height: 80 },
        { src: "/media/image/320", width: 320, height: 320 },
        { src: "/media/image/640", width: 640, height: 640 },
        { src: "/media/image/1600", width: 1600, height: 1600 },
        { src: "/media/image/4096", width: 4096, height: 4096 },
      ],
      palette: {} as never,
    }),
  ).toEqual([
    { src: "/media/image/80", sizes: "80x80" },
    { src: "/media/image/320", sizes: "320x320" },
    { src: "/media/image/640", sizes: "640x640" },
  ]);
});

it("prefers canonicalSrc when present", () => {
  expect(
    mediaSessionArtwork({
      id: "img-2",
      width: 640,
      height: 320,
      sources: [
        {
          src: "streamist://media/image/640",
          canonicalSrc: "https://example.com/media/image/640",
          width: 640,
          height: 320,
        },
      ],
      palette: {} as never,
    }),
  ).toEqual([{ src: "https://example.com/media/image/640", sizes: "640x320" }]);
});
