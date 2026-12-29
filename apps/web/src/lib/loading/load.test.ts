import { expect, it } from "vite-plus/test";

import { appearance, failureOf, fresh, isReading, shown, type Load, type Reading } from "./load.ts";

const loading: Reading = { status: "loading" };
const failed: Reading = { status: "failed", error: "why" };

it.each<[Load<"all", "some">, ReturnType<typeof appearance>, "all" | "some" | null, "all" | null]>([
  [{ status: "idle" }, "waiting", null, null],
  [loading, "waiting", null, null],
  [failed, "failed", null, null],
  [{ status: "partial", value: "some", rest: loading }, "shown", "some", null],
  [{ status: "partial", value: "some", rest: failed }, "failed", "some", null],
  [{ status: "ready", value: "all", refresh: null }, "shown", "all", "all"],
  [{ status: "ready", value: "all", refresh: { status: "due" } }, "shown", "all", null],
  [{ status: "ready", value: "all", refresh: loading }, "shown", "all", null],
  [{ status: "ready", value: "all", refresh: failed }, "outdated", "all", null],
])("classifies %o load states", (load, looks, toShow, toRelyOn) => {
  expect(appearance(load)).toBe(looks);
  expect(shown(load)).toBe(toShow);
  expect(fresh(load)).toBe(toRelyOn);
  const text = JSON.stringify(load);
  expect(isReading(load)).toBe(text.includes("loading"));
  expect(failureOf(load)?.error ?? null).toBe(text.includes("why") ? "why" : null);
});

it("requires narrowing the discriminated union before accessing value", () => {
  const load = { status: "partial", value: "some", rest: loading } as Load<"all", "some">;
  // @ts-expect-error -- value may not exist on all union variants
  expect(load.value).toBe("some");
  // @ts-expect-error -- partial value is not assignable to full value
  const all: "all" | null = shown(load);
  expect(all).toBe("some");
});
