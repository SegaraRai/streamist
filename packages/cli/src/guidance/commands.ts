import type { Command } from "@commander-js/extra-typings";

import { contextOf } from "../shared/context.ts";

export function registerGuidance(program: Command) {
  program
    .command("policy")
    .description(
      "Show how you want your library organized, as agents read it (edit it in Settings)",
    )
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const policy = await (await ctx.client()).policy();
      ctx.out.data(policy, () => {
        if (policy.text) {
          process.stdout.write(policy.text + "\n");
        } else {
          ctx.out.info("No library policy yet. Write one in Settings in your browser.");
        }
      });
    });
  program
    .command("guide")
    .description("List the guides to organizing a library, or print one")
    .argument("[id]")
    .action(async (id, _options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      if (id === undefined) {
        const guides = await client.guides();
        ctx.out.data({ guides }, () => {
          ctx.out.table(guides, [
            {
              header: "ID",
              value: (guide) => guide.id,
            },
            {
              header: "TITLE",
              value: (guide) => guide.title,
            },
            {
              header: "SUMMARY",
              value: (guide) => guide.summary,
            },
          ]);
        });
        return;
      }
      const guide = await client.guide(id);
      ctx.out.data(guide, () => {
        process.stdout.write(guide.text.trimEnd() + "\n");
      });
    });
}
