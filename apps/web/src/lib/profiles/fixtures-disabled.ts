import type { BackupStatus, PublicJobDetail, PublicLibraryEntity } from "@streamist/core";

import type { LibrarySnapshot } from "#lib/types.ts";

import type { FixtureProfileId } from "./fixtures";

const unavailable = (): never => {
  throw new Error("Development fixtures are not included in this product build");
};

export const fixtureJobDetails: Record<string, PublicJobDetail> = {};
export const fixtureTrackText: Record<string, { comment: string | null; lyrics: string | null }> =
  {};
export const fixtureUploadIntents = [];
export const isFixtureProfileId = (value: string | null): value is FixtureProfileId =>
  value === "standard" || value === "empty" || value === "large";
export const fixtureImageEntities = (_library: LibrarySnapshot): PublicLibraryEntity[] => [];
export const fixtureLibraryFor = (_profile: FixtureProfileId): LibrarySnapshot => unavailable();

export const fixtureStorageKey = "";
export const fixtureBackups: BackupStatus | null = null;
