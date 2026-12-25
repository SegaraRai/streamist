import { z } from "zod";

import { ProfilesResponseSchema, selectProfile } from "../library/profiles.ts";
import { AGENT_TOOLS, type AgentToolInput, type AgentToolName } from "./agent-tools.ts";
import { agentClient, type AgentToolResult, type AgentToolRuntime } from "./client.ts";
import { accountHandlers } from "./tools/account.ts";
import { browseHandlers } from "./tools/browse.ts";
import { bulkHandlers } from "./tools/bulk.ts";
import { catalogHandlers } from "./tools/catalog.ts";
import { imageHandlers } from "./tools/images.ts";
import { importHandlers } from "./tools/imports.ts";
import { jobHandlers } from "./tools/jobs.ts";
import { maintenanceHandlers } from "./tools/maintenance.ts";
import { playbackHandlers } from "./tools/playback.ts";
import { playlistHandlers } from "./tools/playlists.ts";
import { profileHandlers } from "./tools/profiles.ts";

export type { AgentToolResult, AgentToolRuntime } from "./client.ts";

export type AgentToolHandlers = {
  [Name in AgentToolName]: (input: AgentToolInput<Name>) => Promise<AgentToolResult>;
};

/** The header that names the profile a request is made as. */
const PROFILE_HEADER = "x-streamist-profile";

/**
 * Runs the agent tools through the HTTP API, so they pass the same validation and authorization as
 * any other client. A tool fails with an error when the API refuses or cannot be reached. A tool
 * given a profile runs as that profile, with the caller's own authorization: its requests name the
 * profile, and its answer says which one it was.
 */
export function agentToolHandlers(runtime: AgentToolRuntime): AgentToolHandlers {
  const handlers = profileBlindHandlers(runtime);
  const asProfile = (tool: AgentToolName) =>
    async function (input: { profile?: string | undefined }): Promise<AgentToolResult> {
      if (input.profile === undefined) {
        return (handlers[tool] as (input: unknown) => Promise<AgentToolResult>)(input);
      }
      const response = await runtime.fetch("/manage/profiles", {
        method: "GET",
      });
      // A token for playback alone cannot list the profiles to choose from.
      if (response.status === 403) {
        return {
          value: {
            outcome: "profiles_unreadable",
            message: "Choosing a profile needs the library:read scope.",
          },
          isError: true,
        };
      }
      if (!response.ok) {
        throw new Error("Streamist HTTP " + response.status);
      }
      const { profiles } = z
        .object({
          ok: z.literal(true),
          data: ProfilesResponseSchema,
        })
        .parse(await response.json()).data;
      const selected = selectProfile(profiles, input.profile);
      if ("error" in selected) {
        return {
          value: {
            outcome: selected.error === "ambiguous" ? "ambiguous_profile" : "unknown_profile",
            profiles: profiles.map(({ id, name, kind }) => ({
              id,
              name,
              kind,
            })),
          },
          isError: true,
        };
      }
      const { id, name: profileName, kind } = selected.profile;
      const scoped = profileBlindHandlers({
        ...runtime,
        fetch: (path, init) =>
          runtime.fetch(path, {
            ...init,
            // A plain object: some surfaces spread the headers they are given.
            headers: {
              ...Object.fromEntries(new Headers(init.headers)),
              [PROFILE_HEADER]: id,
            },
          }),
      });
      const answer = await (scoped[tool] as (input: unknown) => Promise<AgentToolResult>)(input);
      return {
        ...answer,
        value: {
          profile: {
            id,
            name: profileName,
            kind,
          },
          ...(answer.value && typeof answer.value === "object" && !Array.isArray(answer.value)
            ? answer.value
            : {
                result: answer.value,
              }),
        },
      };
    };
  return Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      "profile" in AGENT_TOOLS[name as AgentToolName].input
        ? asProfile(name as AgentToolName)
        : handler,
    ]),
  ) as AgentToolHandlers;
}

/** The tools as the caller's default profile, which a profile given to a tool replaces. */
function profileBlindHandlers(runtime: AgentToolRuntime): AgentToolHandlers {
  const client = agentClient(runtime);
  return {
    ...browseHandlers(client),
    ...playlistHandlers(client),
    ...playbackHandlers(client),
    ...catalogHandlers(client),
    ...bulkHandlers(client),
    ...importHandlers(client),
    ...imageHandlers(client),
    ...jobHandlers(client),
    ...profileHandlers(client),
    ...maintenanceHandlers(client),
    ...accountHandlers(client),
  };
}
