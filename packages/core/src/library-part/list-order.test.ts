import { expect, it } from "vite-plus/test";

import { ListOrderSchema, listOrderOf } from "./list-order.ts";

it("takes the default order of a kind by its name, and turns it around", () => {
  expect(listOrderOf("album", undefined)).toEqual({ by: "default", reversed: false });
  expect(listOrderOf("album", "-added")).toEqual({ by: "default", reversed: true });
  expect(listOrderOf("playlist", "-title")).toEqual({ by: "default", reversed: true });
  expect(listOrderOf("album", "-title")).toEqual({ by: "title", reversed: true });
  expect(listOrderOf("artist", "recent")).toEqual({ by: "recent", reversed: false });
});

it("keeps the default order of a kind that does not have the one asked for", () => {
  for (const order of ["-released", "-added", "artist"] as const) {
    expect(listOrderOf("playlist", order)).toEqual({ by: "default", reversed: false });
  }
});

it("accepts only known orders", () => {
  expect(ListOrderSchema.safeParse("-released").success).toBe(true);
  expect(ListOrderSchema.safeParse("--released").success).toBe(false);
  expect(ListOrderSchema.safeParse("name").success).toBe(false);
});
