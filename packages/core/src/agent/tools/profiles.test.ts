import { expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

it("returns not_found when deleting a missing profile", async () => {
  const { tools, requests } = handlers(() =>
    Response.json(
      {
        error: "",
      },
      {
        status: 404,
      },
    ),
  );
  expect(await tools.delete_profile({ profileId: "01934c3a-0000-7000-8000-00000000000d" })).toEqual(
    {
      value: {
        outcome: "not_found",
      },
      isError: true,
    },
  );
  expect(requests[0]).toMatchObject({
    method: "DELETE",
  });
});
