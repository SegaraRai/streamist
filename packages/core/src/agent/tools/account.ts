import { z } from "zod";

import {
  INVITATION_EXPIRY_DAYS,
  InvitationCreatedSchema,
  InvitationSummarySchema,
  MemberSummarySchema,
} from "../../account/members.ts";
import {
  AccountUpdateRequestSchema,
  GrantNameSchema,
  GrantRevokeResultSchema,
  GrantSummarySchema,
  PasskeySummarySchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "../../account/signins.ts";
import { USERNAME_MAX_LENGTH, lineInput } from "../../text/text.ts";
import { answerData, assertOk, err, notFound, ok, type AgentClient } from "../client.ts";
import { tool, type HandlersOf } from "../tool.ts";

const appIdInput = z.string().min(1).describe("Connected app ID from list_signins.");

export const accountTools = {
  update_account: tool({
    scopes: ["account:write"],
    effect: "destructive",
    description:
      "Update the account's display name or language (locale: en, ja, or auto to match each device's language).",
    input: AccountUpdateRequestSchema.shape,
  }),
  list_signins: tool({
    scopes: ["signins:read"],
    effect: "read",
    description:
      "List active browser sessions, connected apps (CLI, MCP clients, native apps), and registered passkey names for the account. The caller's own grant is marked with current.",
    input: {},
  }),
  rename_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    description: "Set a display name for a connected app to distinguish it from others.",
    input: {
      appId: appIdInput,
      name: GrantNameSchema.nullable().describe("Pass null to revert to the app's default name."),
    },
  }),
  disconnect_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Immediately revoke a connected app's access; it must re-authorize to reconnect. Disconnecting the caller's own grant terminates this session. Confirm with the user first.",
    input: {
      appId: appIdInput,
    },
  }),
  sign_out_browser: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Immediately sign out a browser session; the user must sign in again with a passkey. Confirm with the user first.",
    input: {
      sessionId: z.string().min(1).describe("Browser session ID from list_signins."),
    },
  }),
  list_members: tool({
    scopes: ["members:read"],
    effect: "read",
    description:
      "List members of this Streamist instance and its open invitation links. Only the instance owner may call this tool.",
    input: {},
  }),
  create_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description: `Create a single-use invitation link to register one new member of this Streamist instance. Expires in ${String(INVITATION_EXPIRY_DAYS)} days. Creating a link for a username replaces any existing link for that username. The URL is returned only once in this response: share it only with the user. Only the instance owner may call this tool. Confirm with the user first.`,
    input: {
      username: lineInput(USERNAME_MAX_LENGTH)
        .nullable()
        .describe("Fixed username for the invitee, or null to let them choose their own."),
    },
  }),
  revoke_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Immediately revoke an open invitation link so it can no longer be used to register. Only the instance owner may call this tool. Confirm with the user first.",
    input: {
      invitationId: z.string().min(1).describe("Open invitation ID from list_members."),
    },
  }),
} as const;

export function accountHandlers(client: AgentClient): HandlersOf<typeof accountTools> {
  const { request, send, change } = client;

  return {
    async update_account(patch) {
      const answer = await change("/manage/account", "PATCH", patch);
      return ok(
        answerData(
          answer.body,
          z.object({
            displayName: z.string(),
            locale: z.string(),
          }),
        ),
      );
    },

    async list_signins() {
      const [sessions, apps, passkeys] = await Promise.all([
        request("/manage/account/sessions"),
        request("/manage/account/grants"),
        request("/manage/account/passkeys"),
      ]);
      return ok({
        browsers: answerData(
          sessions,
          z.object({
            sessions: z.array(SessionSummarySchema),
          }),
        ).sessions,
        apps: answerData(
          apps,
          z.object({
            grants: z.array(GrantSummarySchema),
          }),
        ).grants,
        passkeys: answerData(
          passkeys,
          z.object({
            passkeys: z.array(PasskeySummarySchema),
          }),
        ).passkeys.map(({ id, name, createdAt }) => ({
          id,
          name,
          createdAt,
        })),
      });
    },

    async rename_app({ appId, name }) {
      const answer = await change("/manage/account/grants/" + encodeURIComponent(appId), "PATCH", {
        name,
      });
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "renamed",
        name,
      });
    },

    async disconnect_app({ appId }) {
      const answer = await change("/manage/account/grants/" + encodeURIComponent(appId), "DELETE");
      if (!answer.found) {
        return notFound();
      }
      const { revokedCurrent } = answerData(answer.body, GrantRevokeResultSchema);
      return ok({
        outcome: "disconnected",
        revokedCurrent,
      });
    },

    async sign_out_browser({ sessionId }) {
      const answer = await change(
        "/manage/account/sessions/" + encodeURIComponent(sessionId),
        "DELETE",
      );
      if (!answer.found) {
        return notFound();
      }
      const { revokedCurrent } = answerData(answer.body, SessionRevokeResultSchema);
      return ok({
        outcome: "signed_out",
        revokedCurrent,
      });
    },

    async list_members() {
      const [members, invitations] = await Promise.all([
        request("/manage/instance/members"),
        request("/manage/instance/invitations"),
      ]);
      return ok({
        members: answerData(members, z.object({ members: z.array(MemberSummarySchema) })).members,
        invitations: answerData(
          invitations,
          z.object({ invitations: z.array(InvitationSummarySchema) }),
        ).invitations,
      });
    },

    async create_invitation({ username }) {
      const response = await send("/manage/instance/invitations", "POST", { username });
      if (response.status === 409) {
        // Too many open links, or a member already has the username: the code says which.
        const { error } = z
          .object({
            error: z.object({ code: z.string() }),
          })
          .parse(await response.json());
        return err({
          outcome: error.code,
        });
      }
      assertOk(response);
      const created = answerData(await response.json(), InvitationCreatedSchema);
      return ok({
        outcome: "created",
        ...created,
      });
    },

    async revoke_invitation({ invitationId }) {
      const answer = await change(
        "/manage/instance/invitations/" + encodeURIComponent(invitationId),
        "DELETE",
      );
      if (!answer.found) {
        return notFound();
      }
      return ok({
        outcome: "revoked",
      });
    },
  };
}
