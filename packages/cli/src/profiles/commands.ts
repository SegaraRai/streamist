import { Option, type Command } from "@commander-js/extra-typings";
import { selectProfile, type ProfileVisibilitySubjectType } from "@streamist/core/library";
import pc from "picocolors";

import { readAccounts, saveAccounts } from "../auth/accounts.ts";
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
    .description("Profiles: the owner's, which sees everything, and managed ones that see a part");
  profile
    .command("list")
    .alias("ls")
    .description("List profiles; * marks the one commands act as")
    .action(async (_options, command) => {
      const ctx = contextOf(command);
      // Query as the owner so a deleted saved profile does not block listing or switching profiles.
      const profiles = await (await ctx.ownerClient()).profiles();
      const selection = await ctx.profileSelection();
      const selected = selection ? selectProfile(profiles, selection.selector) : null;
      const active =
        selected === null
          ? profiles.find(({ kind }) => kind === "owner")
          : "profile" in selected
            ? selected.profile
            : undefined;
      ctx.out.data({ profiles, activeProfileId: active?.id ?? null }, () =>
        ctx.out.table(profiles, [
          { header: "", value: (p) => (p.id === active?.id ? pc.green("*") : " ") },
          { header: "ID", value: (p) => p.id },
          { header: "KIND", value: (p) => p.kind },
          { header: "DEFAULT", value: (p) => p.defaultVisibility },
          { header: "NAME", value: (p) => p.name },
        ]),
      );
    });
  profile
    .command("use")
    .description(
      "Act as a profile, by name or ID, in this account's later commands; owner for the whole library",
    )
    .argument("<profile>")
    .action(async (selector, _options, command) => {
      const ctx = contextOf(command);
      const account = await ctx.savedAccount();
      if (!account) {
        throw new Error(
          "STREAMIST_ORIGIN signs in without a saved account: set STREAMIST_PROFILE.",
        );
      }
      const selected = selectProfile(await (await ctx.ownerClient()).profiles(), selector);
      if ("error" in selected) {
        throw new Error(
          selected.error === "ambiguous"
            ? `Several profiles are named ${selector}; give the ID from streamist profile list.`
            : `No profile ${selector}. Run streamist profile list.`,
        );
      }
      const { profile: chosen } = selected;
      const data = await readAccounts();
      const entry = data.accounts.find(({ name }) => name === account.name);
      if (!entry) {
        throw new Error(`Unknown account ${account.name}.`);
      }
      if (chosen.kind === "owner") {
        delete entry.profile;
      } else {
        entry.profile = chosen.id;
      }
      await saveAccounts(data);
      ctx.out.data(
        {
          account: entry.name,
          profile: chosen,
        },
        () => ctx.out.success(`${entry.name} now acts as ${chosen.name}`),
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
