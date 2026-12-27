import type { Command } from "@commander-js/extra-typings";
import { GrantNameSchema } from "@streamist/core/account";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf } from "../shared/context.ts";

const date = (value: string) => new Date(value).toLocaleString();

export function registerSignins(program: Command) {
  const signins = program
    .command("signins")
    .description("List and revoke active sign-ins for your account");

  signins
    .command("list", { isDefault: true })
    .description("List signed-in browsers, connected apps and passkeys")
    .action(async (_options, cmd) => {
      const ctx = contextOf(cmd);
      const result = await (await ctx.client()).signins();
      ctx.out.data(result, () => {
        ctx.out.info(pc.bold("Connected apps"));
        ctx.out.table(
          result.apps,
          [
            { header: "ID", value: (a) => a.id },
            { header: "NAME", value: (a) => a.name ?? a.client.name },
            {
              header: "CLIENT",
              // For URL-identified OAuth clients, display the verified host alongside the self-reported name.
              value: (a) => (a.client.host ? `${a.client.name} (${a.client.host})` : a.client.name),
            },
            { header: "LAST ACTIVE", value: (a) => date(a.lastUsedAt) },
            { header: "", value: (a) => (a.current ? pc.green("this CLI") : "") },
          ],
          "No app is connected.",
        );
        ctx.out.info(pc.bold("Browsers"));
        ctx.out.table(
          result.browsers,
          [
            { header: "ID", value: (b) => b.id },
            { header: "BROWSER", value: (b) => b.userAgent ?? "" },
            { header: "LAST SEEN", value: (b) => date(b.lastSeenAt) },
          ],
          "No browser is signed in.",
        );
        ctx.out.info(pc.bold("Passkeys"));
        ctx.out.table(
          result.passkeys,
          [
            { header: "NAME", value: (p) => p.name },
            { header: "ADDED", value: (p) => date(p.createdAt) },
          ],
          "No passkey is registered.",
        );
      });
    });

  signins
    .command("rename")
    .description(
      "Set a display name for a connected app; omit name to reset to the app's default name",
    )
    .argument("<appId>")
    .argument("[name]")
    .action(async (appId, name, _options, cmd) => {
      const ctx = contextOf(cmd);
      const parsed = name === undefined ? null : GrantNameSchema.parse(name);
      await (await ctx.client()).renameApp(appId, parsed);
      ctx.out.data({ appId, name: parsed }, () => {
        ctx.out.info(parsed ? `Renamed to ${parsed}` : "Showing the app's own name");
      });
    });

  signins
    .command("disconnect")
    .description("Immediately disconnect a connected app")
    .argument("<appId>")
    .option("-y, --yes", "Disconnect without asking")
    .action(async (appId, options, cmd) => {
      const ctx = contextOf(cmd);
      if (!options.yes && !(await confirm(`Disconnect ${appId}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      const revokedCurrent = await (await ctx.client()).disconnectApp(appId);
      ctx.out.data({ appId, revokedCurrent }, () => {
        ctx.out.info(
          revokedCurrent
            ? "Disconnected this CLI; run streamist login to sign in again"
            : "Disconnected",
        );
      });
    });

  signins
    .command("sign-out")
    .description("Immediately sign out a browser session")
    .argument("<sessionId>")
    .option("-y, --yes", "Sign out without asking")
    .action(async (sessionId, options, cmd) => {
      const ctx = contextOf(cmd);
      if (!options.yes && !(await confirm(`Sign out browser ${sessionId}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await (await ctx.client()).signOutBrowser(sessionId);
      ctx.out.data({ sessionId }, () => {
        ctx.out.info("Signed out");
      });
    });
}
