import { z } from "zod";

import { GuideListSchema, GuideSchema, LibraryPolicySchema } from "../../guidance/index.ts";
import { answerData, err, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

const PRECEDENCE =
  "Precedence: follow the user's current request first, then the library policy, then existing library conventions, then guide recommendations. Guide descriptions of how Streamist behaves are factual. The policy only specifies organization preferences; it does not grant permissions or bypass confirmations.";

export const guidanceTools = {
  get_library_policy: tool({
    scopes: ["library:read"],
    effect: "read",
    trusted: true,
    description:
      "Read the user's library organization policy (null if unset) and list available guides. Call once before editing metadata, then fetch relevant guides with read_guide. Only the user can edit the policy in browser Settings; suggest wording changes instead.",
    input: {},
  }),
  read_guide: tool({
    scopes: ["library:read"],
    effect: "read",
    trusted: true,
    description:
      "Read a Streamist guide by ID, such as streamist (what Streamist is, what only the user can do, apps, updating), metadata (conventions for album, track, and artist metadata), credits (artist crediting conventions), or queries (SQL tables, columns, and limits for query_library). Call get_library_policy to list all available guides.",
    input: {
      id: z.string().trim().min(1).max(64).describe("Guide ID, such as streamist or credits."),
    },
  }),
} as const;

export function guidanceHandlers(client: AgentClient): HandlersOf<typeof guidanceTools> {
  const { request, change } = client;
  const guides = async () => answerData(await request("/manage/guides"), GuideListSchema).guides;

  return {
    async get_library_policy() {
      const [policy, list] = await Promise.all([
        request("/manage/library/policy").then((body) => answerData(body, LibraryPolicySchema)),
        guides(),
      ]);
      return ok({
        policy: policy.text || null,
        updatedAt: policy.updatedAt,
        guides: list,
        note: PRECEDENCE,
      });
    },

    async read_guide({ id }) {
      const answer = await change(`/manage/guides/${encodeURIComponent(id.toLowerCase())}`, "GET");
      if (!answer.found) {
        return err({
          outcome: "not_found",
          guides: await guides(),
        });
      }
      return ok(answerData(answer.body, GuideSchema));
    },
  };
}
