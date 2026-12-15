import type { Command } from "@commander-js/extra-typings";
import pc from "picocolors";

import { contextOf } from "../shared/context.ts";

const date = (value: string) => new Date(value).toLocaleString();

export function registerMembers(program: Command) {
  program
    .command("members")
    .description("List the instance's members and open invitation links (instance owner only)")
    .addHelpText(
      "after",
      "\nInvitation links are made and revoked in the web or native app, under Instance.",
    )
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const result = await (await ctx.client()).members();
      ctx.out.data(result, () => {
        ctx.out.info(pc.bold("Members"));
        ctx.out.table(result.members, [
          { header: "USERNAME", value: (m) => m.username },
          { header: "NAME", value: (m) => m.displayName },
          { header: "JOINED", value: (m) => date(m.createdAt) },
          { header: "LAST ACTIVE", value: (m) => (m.lastActiveAt ? date(m.lastActiveAt) : "") },
          { header: "", value: (m) => (m.owner ? pc.green("owner") : "") },
        ]);
        ctx.out.info(pc.bold("Invitation links"));
        ctx.out.table(
          result.invitations,
          [
            { header: "ID", value: (i) => i.id },
            { header: "USERNAME", value: (i) => i.username ?? pc.dim("any") },
            { header: "EXPIRES", value: (i) => date(i.expiresAt) },
          ],
          "No invitation link is open.",
        );
      });
    });
}
