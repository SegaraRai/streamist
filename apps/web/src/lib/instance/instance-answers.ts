import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";

import { getBackups, getInvitations, getMembers } from "./instance.ts";

export const membersOf = perApp((app) => new OneAnswer(() => getMembers(app.client)));

export const invitationsOf = perApp((app) => new OneAnswer(() => getInvitations(app.client)));

export const backupsOf = perApp((app) => new OneAnswer(() => getBackups(app.client)));
