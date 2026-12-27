import type { Command } from "@commander-js/extra-typings";

import { contextOf } from "../shared/context.ts";

export function registerUser(program: Command) {
  const user = program
    .command("user")
    .description("Manage the signed-in user's display name and language");
  user
    .command("update")
    .description("Update the display name or language (en, ja, or auto to match each device)")
    .option("--name <displayName>")
    .option("--locale <locale>")
    .action(async (options, command) => {
      const ctx = contextOf(command);
      if (!options.name && !options.locale) {
        throw new Error("Give --name, --locale or both.");
      }
      const updated = await (
        await ctx.client()
      ).updateUser({
        ...(options.name ? { displayName: options.name } : {}),
        ...(options.locale ? { locale: options.locale } : {}),
      });
      ctx.out.data(updated, () =>
        ctx.out.success(`${updated.displayName} (${updated.localeSetting})`),
      );
    });
}
