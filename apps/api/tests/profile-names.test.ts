import { randomUUID, randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import type { LibraryCaller } from "../src/library/types.ts";
import { data, openLibrary } from "./library-fixtures.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    constructor(ctx: DurableObjectState) {
      this.ctx = ctx;
    }
  },
}));

it("keeps profile names unique and the owner's word out of managed ones", async () => {
  const { db, library } = await openLibrary();
  try {
    const caller: LibraryCaller = {
      userId: randomUUIDv7(),
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    for (const name of ["owner", " OWNER "]) {
      expect(
        library.createProfile(caller, {
          name,
          defaultVisibility: "visible",
        }),
      ).toMatchObject({
        ok: false,
        status: 400,
      });
    }
    const kids = data(
      library.createProfile(caller, {
        name: "Kids",
        defaultVisibility: "visible",
      }),
    );
    expect(
      library.changeProfile(kids.id, {
        type: "update",
        body: {
          name: "Owner",
        },
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      library.changeProfile(kids.id, {
        type: "update",
        body: {
          name: "Children",
        },
      }),
    ).toMatchObject({ ok: true });

    // No two profiles share a name, whatever its case: a name chooses a profile.
    expect(
      library.createProfile(caller, {
        name: "CHILDREN",
        defaultVisibility: "hidden",
      }),
    ).toMatchObject({ ok: false, status: 409 });
    const guests = data(
      library.createProfile(caller, {
        name: "Guests",
        defaultVisibility: "visible",
      }),
    );
    expect(
      library.changeProfile(guests.id, {
        type: "update",
        body: {
          name: "children",
        },
      }),
    ).toMatchObject({ ok: false, status: 409 });

    // The owner's own profile is named after the owner, "Owner" by default, and keeps its name.
    const { profiles } = data(library.profiles(caller));
    const owner = profiles.find(({ kind }) => kind === "owner")!;
    expect(
      library.changeProfile(owner.id, {
        type: "update",
        body: {
          name: owner.name,
        },
      }),
    ).toMatchObject({ ok: true });
  } finally {
    db.close();
  }
});

it("assigns UUIDv7 IDs to new profiles while preserving existing random UUIDs", async () => {
  const { db, library } = await openLibrary();
  try {
    const caller = {
      userId: randomUUIDv7(),
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const made = data(library.createProfile(caller, { name: "New", defaultVisibility: "visible" }));
    const { profiles } = data(library.profiles(caller));
    expect(profiles).toHaveLength(2);
    for (const { id } of profiles) {
      expect(z.uuidv7().safeParse(id).success, id).toBe(true);
    }

    const random = randomUUID();
    db.prepare("UPDATE profiles SET profile_id = ? WHERE profile_id = ?").run(random, made.id);
    expect(data(library.profiles({ ...caller, profileId: random })).activeProfileId).toBe(random);
    expect(
      library.changeProfile(random, { type: "update", body: { name: "Renamed" } }),
    ).toMatchObject({ ok: true, data: { id: random, name: "Renamed" } });
  } finally {
    db.close();
  }
});

it("saves a profile with its rules at once, unless it changed since it was read", async () => {
  const { db, library } = await openLibrary();
  try {
    const caller: LibraryCaller = {
      userId: randomUUIDv7(),
      ownerName: "Owner",
      profileId: null,
      mediaOrigin: null,
    };
    const kids = data(library.createProfile(caller, { name: "Kids", defaultVisibility: "hidden" }));
    const save = (body: object) =>
      library.changeProfile(kids.id, {
        type: "save",
        body: { name: "Kids", defaultVisibility: "hidden", rules: [], ...body },
      });
    const first = save({ name: "Children", baseRevision: kids.policyRevision });
    expect(first).toMatchObject({ ok: true, data: { name: "Children" } });
    expect(save({ defaultVisibility: "visible", baseRevision: kids.policyRevision })).toMatchObject(
      { ok: false, status: 409, code: "edit_conflict" },
    );
    const read = library.changeProfile(kids.id, { type: "rules" });
    expect(read).toMatchObject({
      ok: true,
      data: { profile: { name: "Children", defaultVisibility: "hidden" }, rules: [] },
    });
    expect(
      save({ name: "Owner", baseRevision: (first as { data: typeof kids }).data.policyRevision }),
    ).toMatchObject({ ok: false, status: 400 });
  } finally {
    db.close();
  }
});
