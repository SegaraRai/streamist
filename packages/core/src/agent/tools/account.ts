import { z } from "zod";

import {
  AccountUpdateRequestSchema,
  GrantNameSchema,
  GrantRevokeResultSchema,
  GrantSummarySchema,
  INVITATION_EXPIRY_DAYS,
  InvitationCreatedSchema,
  InvitationSummarySchema,
  MemberSummarySchema,
  PasskeySummarySchema,
  SessionRevokeResultSchema,
  SessionSummarySchema,
} from "../../management/management.ts";
import { USERNAME_MAX_LENGTH, lineInput } from "../../text/text.ts";
import { type AgentClient, err, ok } from "../client.ts";
import { type HandlersOf, tool } from "../tool.ts";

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
  const { request, change, runtime } = client;

  return {
    async update_account(patch) {
      const answer = await change("/manage/account", "PATCH", patch);
      return ok(
        z
          .object({
            ok: z.literal(true),
            data: z.object({
              displayName: z.string(),
              locale: z.string(),
            }),
          })
          .parse(answer.body).data,
      );
    },

    async list_signins() {
      const [sessions, apps, passkeys] = await Promise.all([
        request("/manage/account/sessions"),
        request("/manage/account/grants"),
        request("/manage/account/passkeys"),
      ]);
      return ok({
        browsers: z
          .object({
            ok: z.literal(true),
            data: z.object({
              sessions: z.array(SessionSummarySchema),
            }),
          })
          .parse(sessions).data.sessions,
        apps: z
          .object({
            ok: z.literal(true),
            data: z.object({
              grants: z.array(GrantSummarySchema),
            }),
          })
          .parse(apps).data.grants,
        passkeys: z
          .object({
            ok: z.literal(true),
            data: z.object({
              passkeys: z.array(PasskeySummarySchema),
            }),
          })
          .parse(passkeys)
          .data.passkeys.map(({ id, name, createdAt }) => ({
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
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "renamed",
        name,
      });
    },

    async disconnect_app({ appId }) {
      const answer = await change("/manage/account/grants/" + encodeURIComponent(appId), "DELETE");
      if (!answer.found) {
        return err({
          outcome: "not_found",
        });
      }
      const { revokedCurrent } = z
        .object({
          ok: z.literal(true),
          data: GrantRevokeResultSchema,
        })
        .parse(answer.body).data;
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
        return err({
          outcome: "not_found",
        });
      }
      const { revokedCurrent } = z
        .object({
          ok: z.literal(true),
          data: SessionRevokeResultSchema,
        })
        .parse(answer.body).data;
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
      const result = <T extends z.ZodRawShape>(shape: T) =>
        z.object({
          ok: z.literal(true),
          data: z.object(shape),
        });
      return ok({
        members: result({
          members: z.array(MemberSummarySchema),
        }).parse(members).data.members,
        invitations: result({
          invitations: z.array(InvitationSummarySchema),
        }).parse(invitations).data.invitations,
      });
    },

    async create_invitation({ username }) {
      const response = await runtime.fetch("/manage/instance/invitations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ username }),
      });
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
      if (!response.ok) {
        throw new Error("Streamist HTTP " + response.status);
      }
      const { data: created } = z
        .object({
          ok: z.literal(true),
          data: InvitationCreatedSchema,
        })
        .parse(await response.json());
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
        return err({
          outcome: "not_found",
        });
      }
      return ok({
        outcome: "revoked",
      });
    },
  };
}
