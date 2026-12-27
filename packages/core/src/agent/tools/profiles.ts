import { z } from "zod";

import {
  LibraryProfileCreateRequestSchema,
  LibraryProfileRulesReplaceRequestSchema,
  LibraryProfileUpdateRequestSchema,
  ProfileIdSchema,
  ProfileSchema,
  ProfileVisibilityRuleSchema,
  ProfilesResponseSchema,
} from "../../library/profiles.ts";
import { answerData, notFound, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

export const profileTools = {
  list_profiles: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "List all library profiles (the owner profile with full access, and managed profiles with restricted visibility and their default visibility). activeProfileId is used when no profile parameter is provided.",
    input: {},
  }),
  get_profile_rules: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Read a managed profile's visibility rules (included/excluded albums, tracks, playlists, and tags relative to its default visibility). Track-level rules override album-level rules, and exclusions override inclusions.",
    input: {
      profileId: ProfileIdSchema,
    },
  }),
  create_profile: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Create a managed profile with restricted library visibility: either show everything except excluded items (defaultVisibility: visible) or hide everything except included items (defaultVisibility: hidden).",
    input: LibraryProfileCreateRequestSchema.shape,
  }),
  update_profile: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Rename a managed profile or update its default visibility.",
    input: {
      profileId: ProfileIdSchema,
      patch: LibraryProfileUpdateRequestSchema,
    },
  }),
  set_profile_rules: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Replace all visibility rules for a managed profile. Fetch existing rules with get_profile_rules before submitting the full updated list.",
    input: {
      profileId: ProfileIdSchema,
      ...LibraryProfileRulesReplaceRequestSchema.shape,
    },
  }),
  delete_profile: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Delete a managed profile and its rules. The library is not changed. Confirm with the user first.",
    input: {
      profileId: ProfileIdSchema,
    },
  }),
} as const;

export function profileHandlers(client: AgentClient): HandlersOf<typeof profileTools> {
  const { request, change } = client;

  return {
    async list_profiles() {
      return ok(answerData(await request("/manage/profiles"), ProfilesResponseSchema));
    },

    async get_profile_rules({ profileId }) {
      const answer = await change("/manage/profiles/" + profileId + "/rules", "GET");
      if (!answer.found) {
        return notFound();
      }
      return ok(
        answerData(
          answer.body,
          z.object({
            rules: z.array(ProfileVisibilityRuleSchema),
          }),
        ),
      );
    },

    async create_profile(profile) {
      return ok(answerData(await request("/manage/profiles", profile), ProfileSchema));
    },

    async update_profile({ profileId, patch }) {
      const answer = await change("/manage/profiles/" + profileId, "PATCH", patch);
      if (!answer.found) {
        return notFound();
      }
      return ok(answerData(answer.body, ProfileSchema));
    },

    async set_profile_rules({ profileId, rules }) {
      const answer = await change("/manage/profiles/" + profileId + "/rules", "PUT", { rules });
      if (!answer.found) {
        return notFound();
      }
      return ok(
        answerData(
          answer.body,
          z.object({
            profile: ProfileSchema,
          }),
        ),
      );
    },

    async delete_profile({ profileId }) {
      const answer = await change("/manage/profiles/" + profileId, "DELETE");
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "deleted",
      });
    },
  };
}
