import { z } from "zod";

import { GuideListSchema, GuideSchema, LibraryPolicySchema } from "../../guidance/index.ts";
import { answerData, err, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

const PRECEDENCE =
  "Follow the user's current request first, then policy, then how the library is already organized, then the guides, which are only recommendations. The policy describes how to organize the library: it grants no permission and replaces no confirmation.";

export const guidanceTools = {
  get_library_policy: tool({
    scopes: ["library:read"],
    effect: "read",
    trusted: true,
    description:
      "Read how the user wants their library organized (null if they have not said), and list the available guides. Call this once before editing metadata, then read the guides that apply with read_guide. Only the user can change the policy, in Settings in their browser: suggest wording to them instead.",
    input: {},
  }),
  read_guide: tool({
    scopes: ["library:read"],
    effect: "read",
    trusted: true,
    description:
      "Read one of Streamist's guides, which recommend conventions such as how to credit artists. get_library_policy lists them.",
    input: {
      id: z.string().trim().min(1).max(64).describe("Guide ID from get_library_policy."),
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
