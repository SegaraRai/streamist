import { randomUUIDv7 } from "node:crypto";

import { expect, it, vi } from "vite-plus/test";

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
