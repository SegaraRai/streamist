import { describe, expect, it, vi } from "vite-plus/test";

const owner = {
  id: "019b2b6c-0000-7000-8000-000000000001",
  name: "Me",
  kind: "owner",
  defaultVisibility: "visible",
  policyRevision: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const kids = {
  ...owner,
  id: "019b2b6c-0000-7000-8000-000000000002",
  name: "Kids",
  kind: "managed",
};

const requests: { path: string; profile: string | null }[] = [];
let saved: string | undefined;

vi.mock("../auth/session.ts", () => {
  const api = (profile: string | null) => ({
    async json(path: string) {
      requests.push({ path, profile });
      return path === "/api/manage/profiles"
        ? { ok: true, data: { profiles: [owner, kids], activeProfileId: owner.id } }
        : { ok: true, data: {} };
    },
    put: async () => ({ etag: "" }),
    asProfile: (id: string) => api(id),
  });
  return {
    connect: async () => ({
      origin: new URL("https://streamist.example"),
      api: api(null),
      account: { name: "default", origin: "", userId: owner.id, displayName: "Me", profile: saved },
    }),
  };
});

const { Context } = await import("./context.ts");

describe("the profile a command acts as", () => {
  it("is the option, else STREAMIST_PROFILE, else the account's saved one, else the owner's", async () => {
    saved = kids.id;
    expect(
      await new Context({ profile: "owner" }, { STREAMIST_PROFILE: "Kids" }).profileSelection(),
    ).toEqual({ selector: "owner", source: "option" });
    expect(await new Context({}, { STREAMIST_PROFILE: "Kids" }).profileSelection()).toEqual({
      selector: "Kids",
      source: "environment",
    });
    expect(await new Context({}, {}).profileSelection()).toEqual({
      selector: kids.id,
      source: "saved",
    });
    saved = undefined;
    expect(await new Context({}, {}).profileSelection()).toBeNull();
    expect(await new Context({}, {}).profile()).toBeNull();
  });

  it("names the profile in every request of the command", async () => {
    saved = undefined;
    requests.length = 0;
    const client = await new Context({ profile: "kids" }, {}).client();
    await client.api.json("/api/playback");
    expect(requests).toEqual([
      { path: "/api/manage/profiles", profile: null },
      { path: "/api/playback", profile: kids.id },
    ]);
  });

  it("explains a profile it cannot find", async () => {
    await expect(new Context({ profile: "Work" }, {}).profile()).rejects.toThrow("No profile Work");
    saved = "019b2b6c-0000-7000-8000-000000000009";
    await expect(new Context({}, {}).profile()).rejects.toThrow("profile use owner");
    saved = undefined;
  });
});
