import { expect, test } from "vite-plus/test";

import { renderUpdaterManifest } from "./updater-manifest.ts";

const input = {
  repository: "owner/name",
  version: "1.2.3",
  date: new Date("2026-12-24T00:00:00Z"),
  installer: "Streamist-v1.2.3-windows-x64-setup.exe",
  signature: "c2lnbmF0dXJl\n",
  apk: "Streamist-v1.2.3-android-arm64.apk",
};

test("names the files of the release and the signature of the installer", () => {
  expect(JSON.parse(renderUpdaterManifest(input))).toEqual({
    version: "1.2.3",
    pub_date: "2026-12-24T00:00:00.000Z",
    platforms: {
      "windows-x86_64": {
        signature: "c2lnbmF0dXJl",
        url: "https://github.com/owner/name/releases/download/v1.2.3/Streamist-v1.2.3-windows-x64-setup.exe",
      },
    },
    android: {
      url: "https://github.com/owner/name/releases/download/v1.2.3/Streamist-v1.2.3-android-arm64.apk",
    },
  });
});

test("refuses an installer without a signature, which no app would accept", () => {
  expect(() =>
    renderUpdaterManifest({
      ...input,
      signature: "\n",
    }),
  ).toThrow("signature");
});
