<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import type { ArtworkSource } from "@streamist/client";
  import {
    isProfileNameTaken,
    isReservedProfileName,
    projectProfileVisibility,
    type ProfileVisibilitySubjectType,
  } from "@streamist/core";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import {
    createLibraryProfile,
    deleteLibraryProfile,
    getProfileRules,
    getProfiles,
    replaceProfileRules,
    updateLibraryProfile,
    type LibraryProfile,
  } from "#lib/settings/settings.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ListPlaceholder from "#lib/ui/ListPlaceholder.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import { virtualGridWindow } from "#lib/ui/virtual-list.ts";

  import { profileAvatarId } from "./avatar.ts";

  const app = useApp();
  const client = app.client;

  type SubjectType = ProfileVisibilitySubjectType;
  type RuleEffect = "inherit" | "include" | "exclude";
  type VisibilityFilter = "all" | "visible" | "hidden" | "override";

  interface VisibilitySubject {
    type: SubjectType;
    id: string;
    label: string;
    /** Shown apart from each other, such as an artist and an album. */
    details: string[];
    accent: string;
    artwork?: ArtworkSource;
  }

  let selectedId = $state<string | null>(null);
  // The owner's profile is listed with the others but has nothing to set: it shows everything.
  let ownerShown = $state(false);
  let name = $state("");
  let defaultVisibility = $state<"visible" | "hidden">("hidden");
  let rules = $state<Record<string, RuleEffect>>({});
  let query = $state("");
  let activeType = $state<SubjectType>("album");
  let visibilityFilter = $state<VisibilityFilter>("all");
  let subjectOrder = $state<Record<string, number>>({});
  let message = $state<MessageDescriptor | null>(null);
  let busy = $state(false);
  let container = $state<HTMLDivElement>();
  let visibleItems = $state<HTMLDivElement>();
  let columns = $state(1);
  let rowHeight = $state(320);
  let rowGap = $state(16);
  let scrollTop = $state(0);
  let viewportHeight = $state(768);

  const managed = $derived(app.profiles.filter(({ kind }) => kind === "managed"));
  const selected = $derived(managed.find(({ id }) => id === selectedId) ?? null);
  // The CLI and agents name the owner's profile "owner"; a profile that has the name keeps it.
  const reservedName = $derived(
    isReservedProfileName(name) && (!selected || name.trim() !== selected.name),
  );
  // Names choose profiles in the CLI and agents, so each one is unique; an old twin keeps its own.
  const takenName = $derived(
    !!name.trim() &&
      (!selected || name.trim() !== selected.name) &&
      isProfileNameTaken(app.profiles, name, selected?.id),
  );
  const tagUsage = $derived(app.library.tagUsage());
  const allSubjects = $derived.by(() => {
    const albums = new Map(
      app.library.collections
        .filter(({ kind }) => kind === "album")
        .map((collection) => [collection.id, collection]),
    );
    return [
      ...app.library.collections
        .filter(({ kind }) => kind === "album" || kind === "playlist")
        .map((collection) => ({
          type: collection.kind as "album" | "playlist",
          id: collection.id,
          label: collection.title,
          details:
            collection.kind === "album"
              ? [collection.artist, collection.year].filter((detail) => detail != null)
              : [$t`Playlist`],
          accent: collection.accent,
          artwork: collection.artwork,
        })),
      ...app.library.tracks.map((track) => {
        const album = track.albumId ? albums.get(track.albumId) : undefined;
        return {
          type: "track" as const,
          id: track.id,
          label: track.title,
          details: [track.artist, track.album],
          accent: track.accent || album?.accent || "#64748b",
          artwork: track.artwork ?? album?.artwork,
        };
      }),
      ...app.library.tags.map((tag) => {
        const count = tagUsage.get(tag.id) ?? { albums: 0, tracks: 0 };
        return {
          type: "tag" as const,
          id: tag.id,
          label: tag.name,
          details: [
            $plural(count.albums, { one: "# album", other: "# albums" }),
            $plural(count.tracks, { one: "# track", other: "# tracks" }),
          ],
          accent: "#64748b",
        };
      }),
    ] as VisibilitySubject[];
  });
  const projection = $derived.by(() =>
    projectProfileVisibility({
      defaultVisibility,
      rules: Object.entries(rules).flatMap(([key, effect]) => {
        if (effect === "inherit") {
          return [];
        }
        const [subjectType, subjectId] = key.split(":");
        if (!subjectId || !isSubjectType(subjectType)) {
          return [];
        }
        return [{ subjectType, subjectId, effect }];
      }),
      tracks: app.library.tracks.map((track) => ({
        id: track.id,
        albumId: track.albumId,
        tagIds: (track.tags ?? []).map(({ id }) => id),
      })),
      albumIds: app.library.collections.filter(({ kind }) => kind === "album").map(({ id }) => id),
      albumTagIds: new Map(
        app.library.collections
          .filter(({ kind }) => kind === "album")
          .map((album) => [album.id, (album.tags ?? []).map(({ id }) => id)]),
      ),
      playlistIds: app.library.collections
        .filter(({ kind }) => kind === "playlist")
        .map(({ id }) => id),
    }),
  );
  const normalizedQuery = $derived(query.trim().toLocaleLowerCase());
  const subjectsForType = $derived(allSubjects.filter(({ type }) => type === activeType));
  const subjects = $derived(
    subjectsForType
      .filter((subject) => {
        const effect = ruleFor(subject);
        const visible = isSubjectVisible(subject);
        return (
          (visibilityFilter === "all" ||
            (visibilityFilter === "visible" && visible) ||
            (visibilityFilter === "hidden" && !visible) ||
            (visibilityFilter === "override" && effect !== "inherit")) &&
          (!normalizedQuery ||
            `${subject.label} ${subject.details.join(" ")}`
              .toLocaleLowerCase()
              .includes(normalizedQuery))
        );
      })
      .toSorted(
        (left, right) =>
          (subjectOrder[subjectKey(left)] ?? Number.MAX_SAFE_INTEGER) -
          (subjectOrder[subjectKey(right)] ?? Number.MAX_SAFE_INTEGER),
      ),
  );
  const visibleCount = $derived(
    subjectsForType.filter((subject) => isSubjectVisible(subject)).length,
  );
  const hiddenCount = $derived(subjectsForType.length - visibleCount);
  const overrideCount = $derived(
    subjectsForType.filter((subject) => ruleFor(subject) !== "inherit").length,
  );
  const typeCounts = $derived({
    album: allSubjects.filter(({ type }) => type === "album").length,
    playlist: allSubjects.filter(({ type }) => type === "playlist").length,
    track: allSubjects.filter(({ type }) => type === "track").length,
    tag: allSubjects.filter(({ type }) => type === "tag").length,
  });
  const window = $derived(
    virtualGridWindow(subjects.length, columns, scrollTop, viewportHeight, rowHeight),
  );
  const windowedSubjects = $derived(
    subjects.slice(window.start, window.end).map((subject, offset) => ({
      subject,
      index: window.start + offset,
    })),
  );
  const rowCount = $derived(Math.ceil(subjects.length / Math.max(1, columns)));
  const totalHeight = $derived(Math.max(0, rowCount * rowHeight - rowGap));

  function isSubjectType(value: string | undefined): value is SubjectType {
    return value === "album" || value === "track" || value === "playlist" || value === "tag";
  }

  function subjectKey(subject: VisibilitySubject) {
    return `${subject.type}:${subject.id}`;
  }

  function ruleFor(subject: VisibilitySubject): RuleEffect {
    return rules[subjectKey(subject)] ?? "inherit";
  }

  function isSubjectVisible(subject: VisibilitySubject) {
    if (subject.type === "track") {
      return projection.visibleTrackIds.has(subject.id);
    }
    if (subject.type === "album") {
      return projection.visibleAlbumIds.has(subject.id);
    }
    if (subject.type === "tag") {
      // A tag has no visibility of its own; show what its rule asks for.
      const effect = ruleFor(subject);
      return effect === "inherit" ? defaultVisibility === "visible" : effect === "include";
    }
    return projection.visiblePlaylistIds.has(subject.id);
  }

  function visibilityReason(subject: VisibilitySubject): string | null {
    switch (projection.visibilityReasons.get(subjectKey(subject))) {
      case "track-shown-by-album-rule-despite-profile-default":
        return $t`This track is shown because its album is set to show.`;
      case "track-hidden-by-album-rule-despite-profile-default":
        return $t`This track is hidden because its album is set to hide.`;
      case "track-shown-by-tag-rule-despite-profile-default":
        return $t`This track is shown because one of its tags is set to show.`;
      case "track-hidden-by-tag-rule-despite-profile-default":
        return $t`This track is hidden because one of its tags is set to hide.`;
      case "album-shown-by-explicit-track-despite-album-rule":
      case "album-shown-by-explicit-track-despite-profile-default":
        return $t`This album is shown because it contains a track that is set to show.`;
      case "album-hidden-without-visible-tracks-despite-album-rule":
      case "album-hidden-without-visible-tracks-despite-profile-default":
        return $t`This album is hidden because none of its tracks are shown.`;
      default:
        return null;
    }
  }

  function visibilityReasonLabel(subject: VisibilitySubject, visible: boolean): string {
    if (subject.type === "track") {
      return visible ? $t`Why this track is shown` : $t`Why this track is hidden`;
    }
    return visible ? $t`Why this album is shown` : $t`Why this album is hidden`;
  }

  function setRule(subject: VisibilitySubject, effect: RuleEffect) {
    rules[subjectKey(subject)] = effect;
  }

  function captureSubjectOrder() {
    subjectOrder = Object.fromEntries(
      allSubjects
        .toSorted((left, right) => Number(isSubjectVisible(right)) - Number(isSubjectVisible(left)))
        .map((subject, index) => [subjectKey(subject), index]),
    );
  }

  function resetFilters() {
    query = "";
    visibilityFilter = "all";
  }

  function selectType(type: SubjectType) {
    activeType = type;
    resetFilters();
  }

  function typeLabel(type: SubjectType) {
    if (type === "album") {
      return $t`Albums`;
    }
    if (type === "playlist") {
      return $t`Playlists`;
    }
    if (type === "tag") {
      return $t`Tags`;
    }
    return $t`Tracks`;
  }

  $effect(() => {
    const currentContainer = container;
    const currentItems = visibleItems;
    if (!currentContainer || !currentItems) {
      return;
    }
    let frame = 0;
    const measureNow = () => {
      const bounds = currentContainer.getBoundingClientRect();
      scrollTop = Math.max(0, -bounds.top);
      viewportHeight = globalThis.innerHeight;
      const styles = getComputedStyle(currentItems);
      const measuredColumns = styles.gridTemplateColumns.split(" ").filter(Boolean).length;
      if (measuredColumns > 0) {
        columns = measuredColumns;
      }
      const measuredGap = Number.parseFloat(styles.rowGap);
      if (Number.isFinite(measuredGap)) {
        rowGap = measuredGap;
      }
      const cards = currentItems.querySelectorAll<HTMLElement>(":scope > article");
      const first = cards[0]?.getBoundingClientRect();
      if (!first?.height) {
        return;
      }
      const nextRow = Array.from(cards)
        .slice(1)
        .map((card) => card.getBoundingClientRect())
        .find((card) => card.top > first.top + 1);
      rowHeight = nextRow ? nextRow.top - first.top : first.height + rowGap;
    };
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureNow);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(currentContainer);
    observer.observe(currentItems);
    globalThis.addEventListener("scroll", measure, { passive: true });
    globalThis.addEventListener("resize", measure, { passive: true });
    measureNow();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      globalThis.removeEventListener("scroll", measure);
      globalThis.removeEventListener("resize", measure);
    };
  });

  async function refreshProfiles() {
    const result = await getProfiles(client);
    app.profiles = result.profiles;
    app.activeProfileId = result.activeProfileId;
  }

  async function edit(profile: LibraryProfile) {
    selectedId = profile.id;
    name = profile.name;
    defaultVisibility = profile.defaultVisibility;
    activeType = "album";
    resetFilters();
    const loaded = await getProfileRules(client, profile.id);
    rules = Object.fromEntries(
      loaded.map((rule) => [`${rule.subjectType}:${rule.subjectId}`, rule.effect]),
    );
    captureSubjectOrder();
  }

  async function createProfile() {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    busy = true;
    try {
      const profile = await createLibraryProfile(client, { name: trimmed, defaultVisibility });
      await refreshProfiles();
      await edit(profile);
      message = msg`Profile created`;
    } finally {
      busy = false;
    }
  }

  function serializedRules(): Array<{
    subjectType: SubjectType;
    subjectId: string;
    effect: "include" | "exclude";
  }> {
    return Object.entries(rules).flatMap(([key, effect]) => {
      if (effect === "inherit") {
        return [];
      }
      const [subjectType, subjectId] = key.split(":");
      if (!subjectId || !isSubjectType(subjectType)) {
        return [];
      }
      return [{ subjectType, subjectId, effect }];
    });
  }

  async function save() {
    if (!selected || !name.trim()) {
      return;
    }
    busy = true;
    try {
      await updateLibraryProfile(client, selected.id, { name: name.trim(), defaultVisibility });
      await replaceProfileRules(client, selected.id, serializedRules());
      await refreshProfiles();
      message = msg`Profile visibility saved`;
    } finally {
      busy = false;
    }
  }

  async function remove() {
    if (!selected) {
      return;
    }
    busy = true;
    try {
      await deleteLibraryProfile(client, selected.id);
      selectedId = null;
      name = "";
      rules = {};
      activeType = "album";
      resetFilters();
      await refreshProfiles();
      message = msg`Profile deleted`;
    } finally {
      busy = false;
    }
  }

  const tagRoot = style.ref("visibility-tag");
  const reasonRoot = style.ref("reason");
  const visibilityItem = style.ref("visibility-item");
</script>

{#snippet visibilityControl(subject: VisibilitySubject, effect: RuleEffect)}
  <fieldset {...style("grid grid-cols-2 gap-2")} aria-label={$t`Visibility for ${subject.label}`}>
    <legend {...style("sr-only")}>
      {$t`Visibility for ${subject.label}`}
    </legend>
    <button
      {...style(
        "px-1.5 py-2 text-xs font-semibold bg-raised rounded-md border border-line aria-pressed:ring-2 aria-pressed:ring-accent",
      )}
      type="button"
      aria-pressed={effect === "include"}
      onclick={() => setRule(subject, effect === "include" ? "inherit" : "include")}
    >
      {$t`Show`}
    </button>
    <button
      {...style(
        "px-1.5 py-2 text-xs font-semibold bg-raised rounded-md border border-line aria-pressed:ring-2 aria-pressed:ring-ink",
      )}
      type="button"
      aria-pressed={effect === "exclude"}
      onclick={() => setRule(subject, effect === "exclude" ? "inherit" : "exclude")}
    >
      {$t`Hide`}
    </button>
  </fieldset>
{/snippet}

{#snippet visibilityTag(
  subject: VisibilitySubject,
  visible: boolean,
  variant: "solid" | "ghost",
  size: "s" | "xs",
  placement: "inline" | "overlay",
  reason: string | null,
)}
  <span
    {...style(
      "inline-flex flex-none items-center gap-1 self-start",
      placement === "inline" && "-mt-0.5",
      placement === "overlay" && "absolute top-2 left-2 shadow-sm",
    )}
  >
    <span
      {...style(
        tagRoot,
        "inline-flex items-center font-bold rounded-full",
        {
          s: "px-2.5 py-1 gap-1.5 text-xs",
          xs: "px-2 py-0.5 gap-1 text-[0.6875rem]",
        }[size],
        {
          ghost:
            "text-accent-text bg-accent/15 data-[visible=false]:text-muted data-[visible=false]:bg-black/10",
          solid:
            "text-accent-ink bg-accent data-[visible=false]:text-white data-[visible=false]:bg-black/80",
        }[variant],
      )}
      data-visible={visible}
    >
      <span
        {...style("icon-lucide--eye", {
          [tagRoot("data-[visible=false]")]: "icon-lucide--eye-off",
        })}
      ></span>
      {visible ? $t`Visible` : $t`Hidden`}
    </span>
    {#if reason}
      <span {...style(reasonRoot, "relative inline-flex")}>
        <button
          {...style(
            "grid size-5 flex-none place-items-center text-muted bg-raised rounded-full shadow-sm transition-colors hover:text-ink",
          )}
          type="button"
          aria-label={visibilityReasonLabel(subject, visible)}
          aria-describedby={`visibility-reason-${subject.type}-${subject.id}`}
        >
          <span {...style("icon-lucide--info")} aria-hidden="true"></span>
        </button>
        <span
          id={`visibility-reason-${subject.type}-${subject.id}`}
          role="tooltip"
          {...style(
            "absolute top-full left-1/2 z-30 mt-1.5 w-max max-w-[min(16rem,calc(100vw-2rem))] px-2.5 py-2 text-xs text-ink leading-relaxed font-medium bg-raised rounded-md border border-line opacity-0 shadow-lg -translate-x-1/2 transition-opacity pointer-events-none",
            { [reasonRoot("or(focus-within,hover)")]: "opacity-100" },
          )}
        >
          {reason}
        </span>
      </span>
    {/if}
  </span>
{/snippet}

<div {...style("grid gap-5")}>
  {#if message}
    <p {...style("text-accent-text")} aria-live="polite">
      {$t(message)}
    </p>
  {/if}
  <div {...style("flex flex-wrap gap-2")}>
    {#if app.ownerProfile}
      <button
        {...style("button-secondary")}
        type="button"
        aria-pressed={ownerShown}
        onclick={() => {
          ownerShown = true;
          selectedId = null;
        }}
      >
        <Avatar {...style("size-6")} id={profileAvatarId(app.ownerProfile, app.user?.id)} />
        {app.ownerProfile.name}
      </button>
    {/if}
    {#each managed as profile}
      <button
        {...style("button-secondary")}
        type="button"
        aria-pressed={!ownerShown && selectedId === profile.id}
        onclick={() => {
          ownerShown = false;
          void edit(profile);
        }}
      >
        <Avatar {...style("size-6")} id={profile.id} />
        {profile.name}
      </button>
    {/each}
    <button
      {...style("button-secondary")}
      type="button"
      onclick={() => {
        ownerShown = false;
        selectedId = null;
        name = "";
        defaultVisibility = "hidden";
        rules = {};
        subjectOrder = {};
        activeType = "album";
        resetFilters();
      }}
    >
      <span {...style("icon-lucide--plus")}></span>
      {$t`New profile`}
    </button>
  </div>

  {#if ownerShown}
    <p {...style("px-1 py-5 text-muted settings-card")}>
      {$t`Your own profile always shows the whole library. Create a profile to show part of it.`}
    </p>
  {:else}
    <form
      {...style("grid px-1 py-5 gap-5 settings-card")}
      onsubmit={(event) => {
        event.preventDefault();
        if (selected) {
          void save();
        } else {
          void createProfile();
        }
      }}
    >
      <div {...style("grid gap-4 sm:grid-cols-2")}>
        <label {...style("form-field")}>
          {$t`Profile name`}
          <input
            {...style("form-control")}
            maxlength="80"
            aria-invalid={reservedName || takenName}
            bind:value={name}
          />
          {#if reservedName}
            <span {...style("text-sm text-danger")}>
              {$t`“owner” stands for your own profile. Choose another name.`}
            </span>
          {:else if takenName}
            <span {...style("text-sm text-danger")}>
              {$t`Another profile has this name. Choose another name.`}
            </span>
          {/if}
        </label>
        <label {...style("form-field")}>
          {$t`Default visibility`}
          <select {...style("form-control")} bind:value={defaultVisibility}>
            <option value="visible">{$t`Show the whole library`}</option>
            <option value="hidden">{$t`Show selected music only`}</option>
          </select>
        </label>
      </div>
      {#if selected}
        <div {...style("flex flex-wrap gap-2")}>
          <button
            {...style("button-primary")}
            type="submit"
            disabled={busy || !name.trim() || reservedName || takenName}
          >
            {$t`Save visibility`}
          </button>
          <button
            {...style("button-danger")}
            type="button"
            disabled={busy}
            onclick={() => {
              void remove();
            }}
          >
            {$t`Delete profile`}
          </button>
        </div>
      {:else}
        <button
          {...style("button-primary button-fit")}
          type="submit"
          disabled={busy || !name.trim() || reservedName || takenName}
        >
          {$t`Create profile`}
        </button>
      {/if}
    </form>

    {#if selected}
      <section {...style("grid gap-4")} aria-label={$t`Item visibility`}>
        <div
          {@attach scrollbar()}
          {...style("flex overflow-x-auto overscroll-x-contain gap-1 border-line border-b")}
          role="tablist"
          aria-label={$t`Item type`}
        >
          {#each ["album", "track", "playlist", "tag"] as type}
            <button
              {...style(
                "inline-flex min-h-11 px-3 flex-none items-center gap-2 text-muted font-semibold border-accent border-b-2 transition-colors not-aria-selected:border-transparent hover:text-ink aria-selected:text-ink",
              )}
              type="button"
              role="tab"
              aria-selected={activeType === type}
              onclick={() => selectType(type as SubjectType)}
            >
              {typeLabel(type as SubjectType)}
              <span {...style("chip")}>
                {app.formatCount(typeCounts[type as SubjectType])}
              </span>
            </button>
          {/each}
        </div>

        {#if subjectsForType.length}
          <div {...style("grid gap-3 sm:grid-cols-[minmax(15rem,1fr)_auto] sm:items-end")}>
            <label {...style("form-field")}>
              {$t`Find music`}
              <input
                bind:value={query}
                {...style("form-control")}
                type="search"
                placeholder={$t`Album, playlist, or track`}
              />
            </label>
            <label {...style("form-field")}>
              {$t`Visibility status`}
              <select {...style("form-control")} bind:value={visibilityFilter}>
                <option value="all">{$t`All items`}</option>
                <option value="visible">{$t`Visible`}</option>
                <option value="hidden">{$t`Hidden`}</option>
                <option value="override">{$t`Overrides only`}</option>
              </select>
            </label>
          </div>
        {/if}

        <div {...style("flex flex-wrap items-center gap-x-4 gap-y-2 text-sm")}>
          <strong {...style("inline-block min-w-20")}>
            {$plural(subjects.length, { one: "# item", other: "# items" })}
          </strong>
          <span {...style("inline-flex items-center gap-1.5")}>
            <span {...style("size-2 bg-accent rounded-full")}></span>
            {$t`${app.formatCount(visibleCount)} visible`}
          </span>
          <span {...style("inline-flex items-center gap-1.5 text-muted")}>
            <span {...style("size-2 bg-subtle rounded-full")}></span>
            {$t`${app.formatCount(hiddenCount)} hidden`}
          </span>
          <span {...style("inline-block text-muted")}>
            {$plural(overrideCount, { one: "# override", other: "# overrides" })}
          </span>
        </div>

        {#if app.library.contents.extent !== "whole"}
          <ListPlaceholder failed={app.library.status === "error"} />
        {:else if !subjectsForType.length}
          <div {...style("grid min-h-48 p-6 place-items-center text-center")}>
            <div {...style("grid justify-items-center gap-2")}>
              <span {...style("icon-lucide--package-open text-2xl text-muted")}></span>
              <strong>
                {$t`No items to manage`}
              </strong>
            </div>
          </div>
        {:else if subjects.length}
          {const viewType = $derived(
            activeType === "track" || activeType === "tag" ? "list" : "grid",
          )}
          <div
            bind:this={container}
            {...style("relative h-(--vv-total) min-h-px", {
              "--vv-total": `${totalHeight}px`,
              "--vv-offset": `${window.startRow * rowHeight}px`,
            })}
            role="tabpanel"
          >
            <div
              bind:this={visibleItems}
              {...style(
                "grid translate-y-(--vv-offset)",
                {
                  list: "grid-cols-1 gap-0",
                  grid: "grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-x-4 gap-y-8 max-sm:grid-cols-2",
                }[viewType],
              )}
              role="list"
            >
              {#each windowedSubjects as entry (subjectKey(entry.subject))}
                {const subject = $derived(entry.subject)}
                {const effect = $derived(ruleFor(subject))}
                {const visible = $derived(isSubjectVisible(subject))}
                {const reason = $derived(visibilityReason(subject))}
                {#if viewType === "list"}
                  <article
                    {...style(
                      visibilityItem,
                      "grid min-h-16 grid-cols-[3.5rem_minmax(0,1fr)_minmax(13rem,18rem)] items-center gap-3 max-sm:grid-cols-[3.5rem_minmax(0,1fr)]",
                    )}
                    role="listitem"
                    aria-posinset={entry.index + 1}
                    aria-setsize={subjects.length}
                    data-visible={visible}
                  >
                    <div
                      {...style("overflow-hidden", {
                        [visibilityItem("data-[visible=false]")]: "brightness-[0.45]",
                      })}
                    >
                      {#if subject.type === "tag"}
                        <span
                          {...style(
                            "grid size-14 place-items-center text-muted bg-raised rounded-ui-sm",
                          )}
                        >
                          <span {...style("icon-lucide--tag text-xl")} aria-hidden="true"></span>
                        </span>
                      {:else}
                        <Artwork
                          id={subject.id}
                          title={subject.label}
                          artwork={subject.artwork}
                          kind="album"
                          size="row"
                        />
                      {/if}
                    </div>
                    <div {...style("min-w-0")}>
                      <div {...style("flex min-w-0 items-start gap-3")}>
                        <strong
                          {...style("line-clamp-2 min-w-0 leading-tight select-text", {
                            [visibilityItem("data-[visible=false]")]: "brightness-[0.45]",
                          })}
                          title={subject.label}
                        >
                          {subject.label}
                        </strong>
                        {@render visibilityTag(subject, visible, "ghost", "xs", "inline", reason)}
                      </div>
                      <small
                        {...style("flex min-w-0 gap-4 text-muted select-text", {
                          [visibilityItem("data-[visible=false]")]: "brightness-[0.45]",
                        })}
                      >
                        {#each subject.details as detail}
                          <span {...style("truncate min-w-0")} title={detail}>
                            {detail}
                          </span>
                        {/each}
                      </small>
                    </div>
                    <div {...style("max-sm:col-span-full")}>
                      {@render visibilityControl(subject, effect)}
                    </div>
                  </article>
                {:else}
                  <article
                    {...style(visibilityItem, "flex min-w-0 flex-col")}
                    role="listitem"
                    aria-posinset={entry.index + 1}
                    aria-setsize={subjects.length}
                    data-visible={visible}
                  >
                    <div {...style("relative")}>
                      <div
                        {...style({
                          [visibilityItem("data-[visible=false]")]: "brightness-[0.45]",
                        })}
                      >
                        <Artwork
                          id={subject.id}
                          title={subject.label}
                          artwork={subject.artwork}
                          kind={subject.type === "playlist" ? "playlist" : "album"}
                        />
                      </div>
                      {@render visibilityTag(subject, visible, "solid", "s", "overlay", reason)}
                    </div>
                    <div {...style("flex pt-2 flex-1 flex-col gap-3")}>
                      <div
                        {...style("min-w-0", {
                          [visibilityItem("data-[visible=false]")]: "brightness-[0.45]",
                        })}
                      >
                        <strong
                          {...style("line-clamp-2 leading-tight select-text")}
                          title={subject.label}
                        >
                          {subject.label}
                        </strong>
                        <small
                          {...style("flex min-w-0 justify-between gap-3 text-muted select-text")}
                        >
                          {#each subject.details as detail}
                            <span
                              {...style("truncate min-w-0 last:max-w-full last:flex-none")}
                              title={detail}
                            >
                              {detail}
                            </span>
                          {/each}
                        </small>
                      </div>
                      <div {...style("mt-auto")}>
                        {@render visibilityControl(subject, effect)}
                      </div>
                    </div>
                  </article>
                {/if}
              {/each}
            </div>
          </div>
        {:else}
          <div {...style("grid min-h-48 p-6 place-items-center text-center")}>
            <div {...style("grid justify-items-center gap-2")}>
              <span {...style("icon-lucide--search-x text-2xl text-muted")}></span>
              <strong>
                {$t`No items match these filters`}
              </strong>
              <button {...style("button-secondary")} type="button" onclick={resetFilters}>
                {$t`Clear filters`}
              </button>
            </div>
          </div>
        {/if}

        <p {...style("text-sm text-muted")}>
          {$t`Albums and artists with no visible tracks are hidden automatically. Empty playlists remain visible when their playlist rule allows them.`}
        </p>
        <p {...style("text-sm text-muted")}>
          {$t`Tag rules apply to tracks through their own tags and their album's tags. Track and album rules take precedence, and a hidden tag wins over a shown one.`}
        </p>
      </section>
    {/if}
  {/if}
</div>
