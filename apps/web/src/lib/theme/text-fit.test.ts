import { describe, expect, it } from "vite-plus/test";

import { heroTitleStyle, nowPlayingTitleStyle } from "./text-fit.ts";

describe("hero title sizing", () => {
  it("reduces the maximum size for visually long titles", () => {
    const maximum = (title: string) =>
      Number(heroTitleStyle(title).match(/--hero-title-max:([\d.]+)rem/u)?.[1]);
    expect(maximum("Short")).toBe(6);
    expect(
      maximum("これは非常に長いアルバムタイトルで画面を占有しすぎないためのテストです"),
    ).toBeLessThan(5);
  });
});

describe("now playing title sizing", () => {
  it("reduces both bounds for visually long titles", () => {
    const bounds = (title: string) => {
      const style = nowPlayingTitleStyle(title);
      return {
        minimum: Number(style.match(/--now-playing-title-min:([\d.]+)rem/u)?.[1]),
        maximum: Number(style.match(/--now-playing-title-max:([\d.]+)rem/u)?.[1]),
      };
    };
    const short = bounds("Short");
    const long = bounds(
      "これは非常に長い楽曲タイトルで複数行になった場合の表示を確認するテストです",
    );
    expect(long.minimum).toBeLessThan(short.minimum);
    expect(long.maximum).toBeLessThan(short.maximum);
  });
});
