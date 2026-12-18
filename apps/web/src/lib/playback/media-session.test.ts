import { expect, it } from "vite-plus/test";

import { mediaSessionArtwork } from "./media-session.ts";

it("selects multiple srcset renditions up to 640px for Web MediaSession", () => {
  expect(
    mediaSessionArtwork({
      src: "/media/image/640",
      srcset:
        "/media/image/80 80w, /media/image/320 320w, /media/image/640 640w, /media/image/1600 1600w, /media/image/4096 4096w",
      width: 640,
      height: 640,
      palette: {} as never,
    }),
  ).toEqual([
    { src: "/media/image/80", sizes: "80x80" },
    { src: "/media/image/320", sizes: "320x320" },
    { src: "/media/image/640", sizes: "640x640" },
  ]);
});

it("falls back to canonicalSrc when srcset is absent", () => {
  expect(
    mediaSessionArtwork({
      src: "/media/image/640",
      canonicalSrc: "https://example.com/media/image/640",
      width: 640,
      height: 320,
      palette: {} as never,
    }),
  ).toEqual([{ src: "https://example.com/media/image/640", sizes: "640x320" }]);
});
