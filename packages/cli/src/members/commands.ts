import type { Command } from "@commander-js/extra-typings";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf } from "../shared/context.ts";

const date = (value: string) => new Date(value).toLocaleString();

/** Commands for the instance owner; they need the members permissions granted at login. */
export function registerMembers(program: Command) {
  program
    .command("members")
    .description("List the instance's members (instance owner only)")
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const members = await (await ctx.client()).members();
      ctx.out.data({ members }, () => {
        ctx.out.table(members, [
          { header: "USERNAME", value: (m) => m.username },
          { header: "NAME", value: (m) => m.displayName },
          { header: "JOINED", value: (m) => date(m.createdAt) },
          { header: "LAST ACTIVE", value: (m) => (m.lastActiveAt ? date(m.lastActiveAt) : "") },
          { header: "", value: (m) => (m.owner ? pc.green("owner") : "") },
        ]);
      });
    });

  program
    .command("invite")
    .description("Create a single-use invitation link for a new member (instance owner only)")
    .argument("[username]", "Fixed username for the invitee; omit to let them choose")
    .action(async (username, _options, cmd) => {
      const ctx = contextOf(cmd);
      const created = await (await ctx.client()).invite(username ?? null);
      ctx.out.data(created, () => {
        process.stdout.write(created.url + "\n");
        ctx.out.info(
          `Works once, until ${date(created.invitation.expiresAt)}. The link is not shown again.`,
        );
        if (created.replaced) {
          ctx.out.info("The earlier link for this username no longer works.");
        }
      });
    });

  program
    .command("backups")
    .description(
      "Show daily backup status; exits with code 1 if the latest backup was incomplete or failed (instance owner only)",
    )
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const status = await (await ctx.client()).backups();
      const { latest } = status;
      if (latest && ["partial", "failed", "interrupted"].includes(latest.outcome)) {
        process.exitCode = 1;
      }
      ctx.out.data(status, () => {
        if (!latest) {
          ctx.out.info(`No backup has run yet. The first runs ${date(status.nextRunAt)}.`);
          return;
        }
        const outcome =
          latest.outcome === "succeeded"
            ? pc.green("succeeded")
            : latest.outcome === "running"
              ? "running"
              : pc.red(latest.outcome);
        ctx.out.fields([
          ["Latest", `${date(latest.startedAt)}  ${outcome}`],
          ["Libraries", String(latest.libraries)],
          ["Error", latest.error ?? undefined],
          [
            "Last complete",
            status.lastSucceededAt ? date(status.lastSucceededAt) : pc.dim("never"),
          ],
          ["Next", date(status.nextRunAt)],
        ]);
        for (const failure of latest.failures) {
          ctx.out.warn(failure);
        }
      });
    });

  const invitations = program
    .command("invitations")
    .description("List and revoke open invitation links (instance owner only)");

  invitations
    .command("list", { isDefault: true })
    .description("List open invitation links")
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const open = await (await ctx.client()).invitations();
      ctx.out.data({ invitations: open }, () => {
        ctx.out.table(
          open,
          [
            { header: "ID", value: (i) => i.id },
            { header: "USERNAME", value: (i) => i.username ?? pc.dim("any") },
            { header: "EXPIRES", value: (i) => date(i.expiresAt) },
          ],
          "No invitation link is open.",
        );
      });
    });

  invitations
    .command("revoke")
    .description("Immediately revoke an open invitation link")
    .argument("<invitationId>")
    .option("-y, --yes", "Revoke without asking")
    .action(async (invitationId, options, cmd) => {
      const ctx = contextOf(cmd);
      if (!options.yes && !(await confirm(`Revoke invitation ${invitationId}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await (await ctx.client()).revokeInvitation(invitationId);
      ctx.out.data({ invitationId }, () => {
        ctx.out.info("Revoked");
      });
    });
}
