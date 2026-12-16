import { Option, type Command } from "@commander-js/extra-typings";
import type { ProfileVisibilitySubjectType } from "@streamist/core";
import pc from "picocolors";

import { confirm } from "../shared/confirm.ts";
import { contextOf } from "../shared/context.ts";

const SUBJECTS = ["album", "track", "playlist", "tag"] as const;

type Subject = { subjectType: string; subjectId: string };

/** `album:ID` as a rule subject. */
function parseSubject(value: string, previous: Subject[] = []): Subject[] {
  const [subjectType = "", subjectId] = value.split(":");
  if (!subjectId || !SUBJECTS.includes(subjectType as ProfileVisibilitySubjectType)) {
    throw new Error(`Expected ${SUBJECTS.join("|")}:ID, got ${value}`);
  }
  return [
    ...previous,
    {
      subjectType,
      subjectId,
    },
  ];
}

const visibility = () =>
  new Option("--default <visibility>", "What the profile shows without a rule").choices([
    "visible",
    "hidden",
  ] as const);

export function registerProfiles(program: Command) {
  const profile = program
    .command("profile")
    .description("Managed profiles, which see part of the library");
  profile
    .command("list")
    .alias("ls")
    .description("List profiles")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      const profiles = await (await ctx.client()).profiles();
      ctx.out.data({ profiles }, () =>
        ctx.out.table(profiles, [
          { header: "ID", value: (p) => p.id },
          { header: "KIND", value: (p) => p.kind },
          { header: "DEFAULT", value: (p) => p.defaultVisibility },
          { header: "NAME", value: (p) => p.name },
        ]),
      );
    });
  profile
    .command("create")
    .description("Create a managed profile")
    .argument("<name>")
    .addOption(visibility().makeOptionMandatory())
    .action(async (name, options, command) => {
      const ctx = contextOf(command);
      const created = await (
        await ctx.client()
      ).createProfile({
        name,
        defaultVisibility: options.default,
      });
      ctx.out.data(created, () => {
        ctx.out.success(`Created ${created.id}`);
        process.stdout.write(created.id + "\n");
      });
    });
  profile
    .command("update")
    .description("Rename a profile or change what it shows by default")
    .argument("<profileId>")
    .option("--name <name>")
    .addOption(visibility())
    .action(async (profileId, options, command) => {
      const ctx = contextOf(command);
      const updated = await (
        await ctx.client()
      ).updateProfile(profileId, {
        ...(options.name ? { name: options.name } : {}),
        ...(options.default ? { defaultVisibility: options.default } : {}),
      });
      ctx.out.data(updated, () => ctx.out.success("Updated"));
    });
  profile
    .command("delete")
    .description("Delete a managed profile and its rules; the library is not changed")
    .argument("<profileId>")
    .option("-y, --yes", "Delete without asking")
    .action(async (profileId, options, command) => {
      const ctx = contextOf(command);
      const client = await ctx.client();
      const found = (await client.profiles()).find(({ id }) => id === profileId);
      if (!found) {
        throw new Error(`No profile ${profileId}`);
      }
      if (!options.yes && !(await confirm(`Delete profile ${pc.bold(found.name)}?`))) {
        ctx.out.warn("Cancelled");
        process.exitCode = 1;
        return;
      }
      await client.deleteProfile(profileId);
      ctx.out.data(
        {
          deleted: profileId,
        },
        () => ctx.out.success("Deleted"),
      );
    });
  const rules = profile
    .command("rules")
    .description("What a profile includes and excludes against its default");
  rules
    .command("get", { isDefault: true })
    .description("List the rules")
    .argument("<profileId>")
    .action(async (profileId, _options, command) => {
      const ctx = contextOf(command);
      const found = await (await ctx.client()).profileRules(profileId);
      ctx.out.data({ rules: found }, () =>
        ctx.out.table(
          found,
          [
            { header: "EFFECT", value: (r) => r.effect },
            { header: "KIND", value: (r) => r.subjectType },
            { header: "ID", value: (r) => r.subjectId },
          ],
          "No rules.",
        ),
      );
    });
  rules
    .command("set")
    .description("Replace every rule, e.g. --include album:ID --exclude tag:ID")
    .argument("<profileId>")
    .option("--include <kind:id>", "Show this (repeatable)", parseSubject)
    .option("--exclude <kind:id>", "Hide this (repeatable)", parseSubject)
    .action(async (profileId, options, command) => {
      const ctx = contextOf(command);
      const replaced = await (
        await ctx.client()
      ).setProfileRules(profileId, [
        ...(options.include ?? []).map((subject) => ({ ...subject, effect: "include" })),
        ...(options.exclude ?? []).map((subject) => ({ ...subject, effect: "exclude" })),
      ]);
      ctx.out.data(replaced, () => ctx.out.success("Rules replaced"));
    });
}
