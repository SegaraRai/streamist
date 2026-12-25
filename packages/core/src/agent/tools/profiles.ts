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
import { err, ok, profileAnswer, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

export const profileTools = {
  list_profiles: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "List the profiles of the library: the owner profile, which sees everything, and managed ones that see a part, each with what it shows by default. activeProfileId is the profile tools use when no profile is given.",
    input: {},
  }),
  get_profile_rules: tool({
    scopes: ["library:read"],
    effect: "read",
    description:
      "Read a managed profile's rules: albums, tracks, playlists and tags it includes or excludes against its default. A track's own rule wins over its album's, and an exclusion over an inclusion.",
    input: {
      profileId: ProfileIdSchema,
    },
  }),
  create_profile: tool({
    scopes: ["library:read", "library:write"],
    effect: "additive",
    description:
      "Create a managed profile, which sees only part of the library: everything but what its rules exclude (defaultVisibility visible), or only what they include (hidden).",
    input: LibraryProfileCreateRequestSchema.shape,
  }),
  update_profile: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description: "Rename a managed profile or change what it shows by default.",
    input: {
      profileId: ProfileIdSchema,
      patch: LibraryProfileUpdateRequestSchema,
    },
  }),
  set_profile_rules: tool({
    scopes: ["library:read", "library:write"],
    effect: "destructive",
    description:
      "Replace every rule of a managed profile. Read them with get_profile_rules and send them back changed.",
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
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: ProfilesResponseSchema,
          })
          .parse(await request("/manage/profiles")).data,
      );
    },

    async get_profile_rules({ profileId }) {
      const answer = await change("/manage/profiles/" + profileId + "/rules", "GET");
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      return ok(
        profileAnswer(
          answer.body,
          z.object({
            rules: z.array(ProfileVisibilityRuleSchema),
          }),
        ),
      );
    },

    async create_profile(profile) {
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: ProfileSchema,
          })
          .parse(await request("/manage/profiles", profile)).data,
      );
    },

    async update_profile({ profileId, patch }) {
      const answer = await change("/manage/profiles/" + profileId, "PATCH", patch);
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      return ok(profileAnswer(answer.body, ProfileSchema));
    },

    async set_profile_rules({ profileId, rules }) {
      const answer = await change("/manage/profiles/" + profileId + "/rules", "PUT", { rules });
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      return ok(
        profileAnswer(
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
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "deleted",
      });
    },
  };
}
