import { ProfilesResponseSchema, selectProfile } from "../library/profiles.ts";
import { AGENT_TOOLS, type AgentToolInput, type AgentToolName } from "./agent-tools.ts";
import {
  agentClient,
  answerData,
  assertOk,
  type AgentToolResult,
  type AgentToolRuntime,
} from "./client.ts";
import { accountHandlers } from "./tools/account.ts";
import { attachmentHandlers } from "./tools/attachments.ts";
import { browseHandlers } from "./tools/browse.ts";
import { bulkHandlers } from "./tools/bulk.ts";
import { catalogHandlers } from "./tools/catalog.ts";
import { guidanceHandlers } from "./tools/guidance.ts";
import { imageHandlers } from "./tools/images.ts";
import { importHandlers } from "./tools/imports.ts";
import { jobHandlers } from "./tools/jobs.ts";
import { maintenanceHandlers } from "./tools/maintenance.ts";
import { playbackHandlers } from "./tools/playback.ts";
import { playlistHandlers } from "./tools/playlists.ts";
import { profileHandlers } from "./tools/profiles.ts";

export type { AgentToolResult, AgentToolRuntime } from "./client.ts";

/** HTTP header specifying the target profile ID for a request. */
const PROFILE_HEADER = "x-streamist-profile";

type AgentToolHandlers = {
  [Name in AgentToolName]: (input: AgentToolInput<Name>) => Promise<AgentToolResult>;
};

/**
 * Builds agent tool handlers backed by the HTTP API so they enforce the same validation and
 * authorization as other clients. Tools throw on unexpected API errors or network failures.
 * When a `profile` argument is provided, requests include the profile header under the caller's
 * authorization and the response includes the resolved profile.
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
      // A playback-only token lacks permission to list profiles.
      if (response.status === 403) {
        return {
          value: {
            outcome: "profiles_unreadable",
            message: "Choosing a profile needs the library:read scope.",
          },
          isError: true,
        };
      }
      assertOk(response);
      const { profiles } = answerData(await response.json(), ProfilesResponseSchema);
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
            // Use a plain object because some runtimes spread the headers object.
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

/** Tool handlers bound to the caller's default profile (overridden when a tool specifies `profile`). */
function profileBlindHandlers(runtime: AgentToolRuntime): AgentToolHandlers {
  const client = agentClient(runtime);
  return {
    ...browseHandlers(client),
    ...guidanceHandlers(client),
    ...playlistHandlers(client),
    ...playbackHandlers(client),
    ...catalogHandlers(client),
    ...bulkHandlers(client),
    ...importHandlers(client),
    ...imageHandlers(client),
    ...attachmentHandlers(client),
    ...jobHandlers(client),
    ...profileHandlers(client),
    ...maintenanceHandlers(client),
    ...accountHandlers(client),
  };
}
