import { msg } from "@lingui/core/macro";
import { describe, expect, it } from "vite-plus/test";

import {
  activateLocale,
  appI18n,
  catalogs,
  localeFrom,
  storedLocale,
  translate,
  errorCodeMessage,
  errorMessage,
  LocalizedError,
} from "./i18n.ts";

describe("i18n catalog", () => {
  it("selects Japanese locale variants and falls back to English", () => {
    expect(localeFrom("ja-JP")).toBe("ja");
    expect(localeFrom("fr")).toBe("en");
    expect(translate("ja", msg`Settings`)).toBe("設定");
  });

  it("interpolates natural-language message descriptors", () => {
    const title = "Track";
    expect(translate("en", msg`Actions for ${title}`)).toBe("Actions for Track");
  });

  it("reads persisted locale safely", () => {
    expect(storedLocale({ getItem: () => "ja" })).toBe("ja");
    expect(storedLocale({ getItem: () => null }, ["fr", "en-US"])).toBe("en");
    expect(storedLocale({ getItem: () => null }, ["ja-JP"])).toBe("ja");
    expect(storedLocale({ getItem: () => "en" }, ["ja-JP"])).toBe("en");
  });

  it("loads extracted and compiled Lingui catalogs", () => {
    expect(Object.keys(catalogs.en)).not.toHaveLength(0);
    expect(Object.keys(catalogs.en)).toHaveLength(Object.keys(catalogs.ja).length);
    activateLocale("en");
    expect(appI18n.locale).toBe("en");
    activateLocale("ja");
    expect(appI18n._(msg`Settings`)).toBe("設定");
  });

  it("localizes profile visibility controls", () => {
    expect(translate("ja", msg`Profiles`)).toBe("プロファイル");
    expect(translate("ja", msg`Switch profile`)).toBe("プロファイルを切り替え");
    expect(translate("ja", msg`Save visibility`)).toBe("表示設定を保存");
  });

  it("reports transform failures as media processing errors", () => {
    const descriptor = errorCodeMessage("transform_failed");
    const error = new LocalizedError(descriptor);
    const message = errorMessage(error, msg`Sync failed`);
    expect(message).toBe(descriptor);
    expect(translate("en", descriptor)).toBe("Media processing failed.");
    expect(translate("ja", descriptor)).toBe("メディア処理に失敗しました。");
    expect(errorMessage(new Error("external"), descriptor)).toBe("external");
  });
});
