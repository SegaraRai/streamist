import type { Command } from "@commander-js/extra-typings";
import pc from "picocolors";
import { z } from "zod";

import { contextOf } from "../shared/context.ts";
import {
  accountName,
  readAccounts,
  saveAccounts,
  selected,
  serverOrigin,
  type Account,
} from "./accounts.ts";
import { browserSession } from "./oauth.ts";
import { accountTokens, chooseTokenPlace, credentialsDirectory } from "./tokens.ts";

async function revoke(entry: Account) {
  const tokens = await accountTokens(entry);
  await tokens.exclusive(async () => {
    const refresh = await tokens.refreshToken();
    if (!refresh) {
      return;
    }
    try {
      const res = await fetch(new URL("/oauth/revoke", serverOrigin(entry.origin)), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        body: new URLSearchParams({
          client_id: "streamist-cli",
          token: refresh,
          token_type_hint: "refresh_token",
        }),
      });
      if (!res.ok) {
        throw new Error();
      }
    } catch {
      console.error("Could not revoke the session on the server.");
    }
    await tokens.clear();
  });
}

export function registerAuth(program: Command) {
  program
    .command("login")
    .description("Sign in to a server in the browser and save it as a named account")
    .argument("<server>", "Server domain or URL")
    .option("--code", "Use manual code entry from the browser when local callback is unreachable")
    .action(async (input, options, command) => {
      const ctx = contextOf(command);
      const data = await readAccounts();
      const server = serverOrigin(input);
      const key = ctx.account ?? "default";
      const previous = data.accounts.find((a) => a.name === key);
      if (previous && previous.origin !== server.origin) {
        throw new Error("Remove this account or choose a different name for this server.");
      }
      // Resolve token storage before signing in so the user does not approve a session that cannot be stored.
      const place = await chooseTokenPlace();
      if (place === "file") {
        console.error(
          `This computer has no Secret Service, so the sign-in will be kept unencrypted in ${credentialsDirectory()}\n`,
        );
      }
      const pair = await browserSession(server, fetch).signIn({
        code: options.code,
      });
      const response = await fetch(new URL("/api/session", server), {
        redirect: "error",
        headers: {
          authorization: "Bearer " + pair.access_token,
        },
      });
      if (!response.ok) {
        throw new Error("Could not read account identity");
      }
      const { id: userId, displayName } = z
        .object({
          ok: z.literal(true),
          data: z.object({ user: z.object({ id: z.uuid(), displayName: z.string() }) }),
        })
        .parse(await response.json()).data.user;
      if (previous && previous.userId !== userId) {
        throw new Error("This name belongs to a different user. Choose another --account name.");
      }
      const entry = {
        name: key,
        origin: server.origin,
        userId,
        displayName,
      };
      const tokens = await accountTokens(entry, {
        place,
      });
      await tokens.exclusive(() =>
        tokens.save(pair.refresh_token, {
          token: pair.access_token,
          expiresAt: pair.expiresAt,
        }),
      );
      data.accounts = [...data.accounts.filter((a) => a.name !== key), entry];
      await saveAccounts(data);
      ctx.out.data(entry, () => ctx.out.success(`${key}: ${displayName} on ${server.origin}`));
    });

  program
    .command("logout")
    .description("Revoke the stored session; the account stays registered")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      await revoke(selected(await readAccounts(), ctx.account));
      ctx.out.success("Signed out");
    });

  const account = program.command("account").description("Manage saved accounts");
  account
    .command("list")
    .alias("ls")
    .description("List saved accounts; * marks the selected one")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const data = await readAccounts();
      const current = data.selected ?? "default";
      ctx.out.data(
        data.accounts.map((entry) => ({
          ...entry,
          selected: entry.name === current,
        })),
        () =>
          ctx.out.table(
            data.accounts,
            [
              { header: "", value: (e) => (e.name === current ? pc.green("*") : " ") },
              { header: "NAME", value: (e) => e.name },
              { header: "USER", value: (e) => e.displayName },
              { header: "SERVER", value: (e) => e.origin },
            ],
            "No accounts. Run streamist login SERVER.",
          ),
      );
    });
  account
    .command("use")
    .description("Select the account used by default")
    .argument("<name>")
    .action(async (name) => {
      const data = await readAccounts();
      data.selected = selected(data, accountName.parse(name)).name;
      await saveAccounts(data);
    });
  account
    .command("remove")
    .alias("rm")
    .description("Sign out and remove a saved account")
    .argument("<name>")
    .action(async (name) => {
      const data = await readAccounts();
      const entry = selected(data, accountName.parse(name));
      await revoke(entry);
      data.accounts = data.accounts.filter((a) => a !== entry);
      if (data.selected === entry.name) {
        delete data.selected;
      }
      await saveAccounts(data);
    });
}
