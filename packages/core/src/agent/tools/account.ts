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

const appIdInput = z.string().min(1).describe("A connected app's ID, as list_signins lists it.");

export const accountTools = {
  update_account: tool({
    scopes: ["account:write"],
    effect: "destructive",
    description:
      "Change the account's display name, or its language (locale: en, ja, or auto to follow each device's language).",
    input: AccountUpdateRequestSchema.shape,
  }),
  list_signins: tool({
    scopes: ["signins:read"],
    effect: "read",
    description:
      "List where the account is signed in: browser sessions, connected apps (the CLI, MCP clients like this one, the native apps) and the names of passkeys. current marks the caller's own.",
    input: {},
  }),
  rename_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    description: "Name a connected app so the account holder can tell it apart.",
    input: {
      appId: appIdInput,
      name: GrantNameSchema.nullable().describe("null shows the app's own name."),
    },
  }),
  disconnect_app: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Disconnect a connected app at once; it must be connected again to return. Disconnecting the caller's own ends this connection. Confirm with the user first.",
    input: {
      appId: appIdInput,
    },
  }),
  sign_out_browser: tool({
    scopes: ["signins:read", "signins:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Sign out a browser session at once; whoever uses it must sign in again with a passkey. Confirm with the user first.",
    input: {
      sessionId: z.string().min(1).describe("A browser session's ID, as list_signins lists it."),
    },
  }),
  list_members: tool({
    scopes: ["members:read"],
    effect: "read",
    description:
      "List the members of this Streamist instance and its open invitation links. Only the instance owner may.",
    input: {},
  }),
  create_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description: `Make a link that registers one new member of this Streamist instance. It works once and expires in ${String(INVITATION_EXPIRY_DAYS)} days. A link for a username replaces the earlier one. The URL is shown only in this answer: give it to the user and to no one else. Only the instance owner may. Confirm with the user first.`,
    input: {
      username: lineInput(USERNAME_MAX_LENGTH)
        .nullable()
        .describe("The username the invitee registers; null lets them choose."),
    },
  }),
  revoke_invitation: tool({
    scopes: ["members:read", "members:write"],
    effect: "destructive",
    confirm: true,
    description:
      "Revoke an open invitation link at once; whoever has it can no longer register. Only the instance owner may. Confirm with the user first.",
    input: {
      invitationId: z
        .string()
        .min(1)
        .describe("An open invitation's ID, as list_members lists it."),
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
