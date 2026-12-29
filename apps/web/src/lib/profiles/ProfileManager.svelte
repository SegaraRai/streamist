<script lang="ts">
  import type { MessageDescriptor } from "@lingui/core";
  import {
    isProfileNameTaken,
    isReservedProfileName,
    type ProfileRules,
    type ProfileVisibilitySubjectType,
  } from "@streamist/core/library";
  import { PROFILE_NAME_MAX_LENGTH } from "@streamist/core/text";
  import { msg, plural, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import ListLoading from "#lib/loading/ListLoading.svelte";
  import { isReading, shown } from "#lib/loading/load.ts";
  import { Loaded } from "#lib/loading/loaded.svelte.ts";
  import { Task } from "#lib/loading/task.svelte.ts";
  import {
    createLibraryProfile,
    deleteLibraryProfile,
    getProfileRules,
    saveLibraryProfile,
    type EditedRule,
  } from "#lib/settings/settings.ts";
  import { useApp } from "#lib/state.svelte.ts";
  import Artwork from "#lib/ui/Artwork.svelte";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ChangedElsewhere from "#lib/ui/ChangedElsewhere.svelte";
  import { scrollbar } from "#lib/ui/scrollbar.ts";
  import { SyncedDraft } from "#lib/ui/synced-draft.svelte.ts";
  import { MeasuredGrid } from "#lib/ui/virtual/measured-grid.svelte.ts";

  import { profileAvatarId } from "./avatar.ts";
  import { VisibilityList, type VisibilitySubject } from "./visibility-list.svelte.ts";

  /** Debounce delay (ms) before querying the server after rule or filter changes. */
  const ASK_PAUSE_MS = 150;

  type SubjectType = ProfileVisibilitySubjectType;
  type RuleEffect = "inherit" | EditedRule["effect"];
  /** Rules by `subjectKey`, in the order of the keys so that equal rules compare as equal. */
  type Rules = Record<string, EditedRule["effect"]>;
  type VisibilityFilter = "all" | "visible" | "hidden" | "override";

  const app = useApp();
  const client = app.client;

  let selectedId = $state<string | null>(null);
  // The owner profile is selectable to explain that it always has full visibility, with no editable rules.
  let ownerShown = $state(false);
  let query = $state("");
  let activeType = $state<SubjectType>("album");
  let visibilityFilter = $state<VisibilityFilter>("all");
  let message = $state<MessageDescriptor | null>(null);

  const task = new Task();
  const busy = $derived(task.running);
  /** The selected profile and its rules as saved. */
  const savedRules = new Loaded<ProfileRules>();

  $effect(() =>
    app.account.follow({
      outdate: () => {
        if (selectedId) {
          savedRules.retry();
        }
      },
    }),
  );

  const managed = $derived(app.profiles.filter(({ kind }) => kind === "managed"));
  const selected = $derived(managed.find(({ id }) => id === selectedId) ?? null);
  const gone = $derived(selectedId !== null && !selected);

  const saved = $derived.by(() => {
    const read = shown(savedRules.state);
    const profile = read?.profile ?? selected;
    return {
      revision: profile?.policyRevision ?? 0,
      form: {
        name: profile?.name ?? "",
        defaultVisibility: profile?.defaultVisibility ?? "hidden",
        rules: inOrder(
          (read?.rules ?? []).map((rule) => [`${rule.subjectType}:${rule.subjectId}`, rule.effect]),
        ),
      },
    };
  });
  /** The form of the selected profile, or of a new one. */
  const draft = new SyncedDraft(
    () => saved.form,
    () => saved.revision,
  );
  const { name, defaultVisibility, rules } = $derived(draft.value);

  function inOrder(entries: readonly (readonly [string, EditedRule["effect"]])[]): Rules {
    return Object.fromEntries(
      entries.toSorted(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
  }

  function change(patch: Partial<typeof saved.form>) {
    draft.value = {
      ...draft.value,
      ...patch,
    };
  }

  // "owner" is reserved for the owner profile in the CLI and agents; allow keeping it if already set.
  const reservedName = $derived(
    isReservedProfileName(name) && (!selected || name.trim() !== selected.name),
  );
  // Profile names must be unique for CLI and agent selection; allow keeping a pre-existing duplicate unchanged.
  const takenName = $derived(
    !!name.trim() &&
      (!selected || name.trim() !== selected.name) &&
      isProfileNameTaken(app.profiles, name, selected?.id),
  );

  /** Server-evaluated visibility list for the profile's rule subjects. */
  const list = new VisibilityList(
    () => client,
    (error) => {
      app.readFailed(error);
    },
  );
  const subjects = $derived(shown(list.state)?.items ?? []);
  const numbers = $derived(list.numbers);
  const subjectCount = $derived(numbers?.counts[activeType] ?? 0);
  /** Whether the loaded visibility list and counts match the currently selected profile. */
  const listed = $derived(savedRules.state.status === "ready" && shown(list.state) !== null);

  /** Last query parameters excluding the draft rules. */
  let askedFor = "";

  $effect(() => {
    if (!selectedId || savedRules.state.status !== "ready") {
      return;
    }
    const question = {
      defaultVisibility,
      rules: serializedRules(),
      type: activeType,
      orderedBy: selectedId,
      ...(visibilityFilter !== "all" && { only: visibilityFilter }),
      ...(query.trim() && { q: query.trim() }),
    };
    const about = JSON.stringify({
      ...question,
      rules: null,
      defaultVisibility: null,
    });
    const stay = about === askedFor;
    const timer = setTimeout(
      () => {
        askedFor = about;
        list.open(question, {
          stay,
        });
      },
      untrack(() => shown(list.state) !== null) ? ASK_PAUSE_MS : 0,
    );
    return () => {
      clearTimeout(timer);
    };
  });

  $effect(() => list.hold());

  $effect(() => app.library.follow(list));

  const viewType = $derived(activeType === "track" || activeType === "tag" ? "list" : "grid");
  const grid = new MeasuredGrid({
    kind: () => `profile-${viewType}`,
    keys: () =>
      subjects.map((subject, index) =>
        subject ? subjectKey(subject) : `waiting-${String(index)}`,
      ),
  });
  const drawn = $derived(grid.window);
  const windowedSubjects = $derived(
    subjects.slice(drawn.start, drawn.end).map((subject, offset) => ({
      key: subject ? subjectKey(subject) : `waiting-${String(drawn.start + offset)}`,
      subject,
      index: drawn.start + offset,
    })),
  );

  $effect(() => {
    list.draw(drawn.start, drawn.end);
  });

  /** Formatted count of items for a subject type (from cached library counts before the list loads), or a dash. */
  function countOf(type: SubjectType): string {
    const count = numbers?.counts[type] ?? app.library.counts?.[type];
    return count === undefined ? "–" : app.formatCount(count);
  }

  function isSubjectType(value: string | undefined): value is SubjectType {
    return value === "album" || value === "track" || value === "playlist" || value === "tag";
  }

  function subjectKey(subject: VisibilitySubject) {
    return `${subject.type}:${subject.id}`;
  }

  function ruleFor(subject: VisibilitySubject): RuleEffect {
    return rules[subjectKey(subject)] ?? "inherit";
  }

  /** Direct rules on the subject take effect immediately; inherited effects update once the server responds. */
  function isSubjectVisible(subject: VisibilitySubject) {
    const effect = ruleFor(subject);
    return effect === "inherit" || subject.type === "album"
      ? subject.visible
      : effect === "include";
  }

  function visibilityReason(subject: VisibilitySubject): string | null {
    switch (subject.reason) {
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

  /** Secondary metadata shown beside the label, such as artist and album. */
  function detailsOf({ about }: VisibilitySubject): string[] {
    switch (about.kind) {
      case "track":
        return [about.track.artist, about.track.album];
      case "tag":
        return [
          $plural(about.albums, { one: "# album", other: "# albums" }),
          $plural(about.tracks, { one: "# track", other: "# tracks" }),
        ];
      default: {
        const { kind, artist, year } = about.collection;
        return kind === "playlist"
          ? [$t`Playlist`]
          : [artist, year].flatMap((detail) => (detail == null ? [] : [String(detail)]));
      }
    }
  }

  function visibilityReasonLabel(subject: VisibilitySubject, visible: boolean): string {
    if (subject.type === "track") {
      return visible ? $t`Why this track is shown` : $t`Why this track is hidden`;
    }
    return visible ? $t`Why this album is shown` : $t`Why this album is hidden`;
  }

  function setRule(subject: VisibilitySubject, effect: RuleEffect) {
    const key = subjectKey(subject);
    const others = Object.entries(rules).filter(([other]) => other !== key);
    change({
      rules: inOrder(effect === "inherit" ? others : [...others, [key, effect]]),
    });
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

  /** Opens the profile `id`, or an empty form for a new one. */
  async function edit(id: string | null) {
    selectedId = id;
    activeType = "album";
    resetFilters();
    savedRules.clear();
    draft.reset();
    if (id) {
      await readRules(id);
    }
  }

  function readRules(id: string) {
    return savedRules.load(() => getProfileRules(client, id));
  }

  async function createProfile() {
    const trimmed = name.trim();
    if (!trimmed) {
      return;
    }
    await task.run(
      async () => {
        const profile = await createLibraryProfile(client, { name: trimmed, defaultVisibility });
        await app.refreshProfiles();
        await edit(profile.id);
        message = msg`Profile created`;
      },
      msg`Could not save the profile`,
    );
  }

  function serializedRules(): EditedRule[] {
    return Object.entries(rules).flatMap(([key, effect]) => {
      const [subjectType, subjectId] = key.split(":");
      if (!subjectId || !isSubjectType(subjectType)) {
        return [];
      }
      return [
        {
          subjectType,
          subjectId,
          effect,
        },
      ];
    });
  }

  async function save() {
    if (!selected || !name.trim() || savedRules.state.status !== "ready") {
      return;
    }
    const { id } = selected;
    // Another profile may be selected before this one is saved.
    const read = async () => {
      await Promise.all([app.refreshProfiles(), selectedId === id && readRules(id)]);
    };
    await task.run(
      async () => {
        await draft.save(async (form, baseRevision) => {
          await saveLibraryProfile(client, id, {
            name: form.name.trim(),
            defaultVisibility: form.defaultVisibility,
            rules: serializedRules(),
            baseRevision,
          });
          await read();
        }, read);
        message = msg`Profile visibility saved`;
      },
      msg`Could not save the profile`,
    );
  }

  async function remove() {
    if (!selected) {
      return;
    }
    const { id } = selected;
    await task.run(
      async () => {
        await deleteLibraryProfile(client, id);
        await edit(null);
        await app.refreshProfiles();
        message = msg`Profile deleted`;
      },
      msg`Could not delete the profile`,
    );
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
          data-tooltip=""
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
  {#if task.error}
    <p {...style("text-danger")} role="alert">
      {typeof task.error === "string" ? task.error : $t(task.error)}
    </p>
  {/if}
  {#if message && !gone}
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
          void edit(null);
        }}
      >
        <Avatar {...style("size-6")} id={profileAvatarId(app.ownerProfile, app.user?.id)} />
        {app.ownerProfile.name}
      </button>
    {/if}
    {#each managed as profile (profile.id)}
      <button
        {...style("button-secondary")}
        type="button"
        aria-pressed={!ownerShown && selectedId === profile.id}
        onclick={() => {
          ownerShown = false;
          void edit(profile.id);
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
        void edit(null);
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
  {:else if gone}
    <p {...style("px-1 py-5 text-muted settings-card")} role="status">
      {$t`This profile was deleted on another device.`}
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
      {#if selected}
        <ChangedElsewhere {draft} />
      {/if}
      <div {...style("grid gap-4 split:grid-cols-2")}>
        <label {...style("form-field")}>
          {$t`Profile name`}
          <input
            {...style("form-control")}
            maxlength={PROFILE_NAME_MAX_LENGTH}
            aria-invalid={reservedName || takenName}
            bind:value={
              () => name,
              (value) =>
                change({
                  name: value,
                })
            }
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
          <select
            {...style("form-control")}
            bind:value={
              () => defaultVisibility,
              (value) =>
                change({
                  defaultVisibility: value,
                })
            }
          >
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
            disabled={
              busy ||
              savedRules.state.status !== "ready" ||
              !name.trim() ||
              reservedName ||
              takenName
            }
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
                {countOf(type as SubjectType)}
              </span>
            </button>
          {/each}
        </div>

        {#if subjectCount || !listed}
          <!-- Reserve layout space while the list is loading. -->
          <fieldset
            disabled={!listed}
            {...style("grid gap-3 split:grid-cols-[minmax(15rem,1fr)_auto] split:items-end")}
          >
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
          </fieldset>
        {/if}

        {#if !listed}
          <div {...style("flex h-lh items-center text-sm")} aria-hidden="true">
            <span {...style("h-2.5 w-64 max-w-full bg-raised rounded-full")}></span>
          </div>
        {:else}
          <div {...style("flex flex-wrap items-center gap-x-4 gap-y-2 text-sm")}>
            <strong {...style("inline-block min-w-20")}>
              {$plural(subjects.length, { one: "# item", other: "# items" })}
            </strong>
            <span {...style("inline-flex items-center gap-1.5")}>
              <span {...style("size-2 bg-accent rounded-full")}></span>
              {$t`${app.formatCount(numbers?.visible ?? 0)} visible`}
            </span>
            <span {...style("inline-flex items-center gap-1.5 text-muted")}>
              <span {...style("size-2 bg-subtle rounded-full")}></span>
              {$t`${app.formatCount(subjectCount - (numbers?.visible ?? 0))} hidden`}
            </span>
            <span {...style("inline-block text-muted")}>
              {$plural(numbers?.overrides ?? 0, { one: "# override", other: "# overrides" })}
            </span>
          </div>
        {/if}

        {#if !listed}
          <ListLoading of={savedRules.state.status !== "ready" ? savedRules : list} />
        {:else if !subjectCount}
          <div {...style("grid min-h-48 p-6 place-items-center text-center")}>
            <div {...style("grid justify-items-center gap-2")}>
              <span {...style("icon-lucide--package-open text-2xl text-muted")}></span>
              <strong>
                {$t`No items to manage`}
              </strong>
            </div>
          </div>
        {:else if subjects.length}
          <div
            {...style("relative h-(--vv-total) min-h-px [overflow-anchor:none]", {
              "--vv-total": drawn.totalHeight === null ? "auto" : `${drawn.totalHeight}px`,
              "--vv-offset": `${drawn.offset}px`,
            })}
            role="tabpanel"
            aria-busy={isReading(list.state)}
          >
            <div
              {@attach grid.attach}
              {...style(
                "grid translate-y-(--vv-offset)",
                {
                  list: "grid-cols-1 gap-0",
                  grid: "grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-x-4 gap-y-8 max-split:grid-cols-2",
                }[viewType],
              )}
              role="list"
            >
              {#each windowedSubjects as entry (entry.key)}
                {#if entry.subject}
                  {const subject = $derived(entry.subject)}
                  {const effect = $derived(ruleFor(subject))}
                  {const visible = $derived(isSubjectVisible(subject))}
                  {const reason = $derived(visibilityReason(subject))}
                  {#if viewType === "list"}
                    <article
                      {...style(
                        visibilityItem,
                        "grid min-h-16 grid-cols-[3.5rem_minmax(0,1fr)_minmax(13rem,18rem)] items-center gap-3 max-split:grid-cols-[3.5rem_minmax(0,1fr)]",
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
                            data-tooltip-if-cut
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
                          {#each detailsOf(subject) as detail}
                            <span {...style("truncate min-w-0")} data-tooltip-if-cut>
                              {detail}
                            </span>
                          {/each}
                        </small>
                      </div>
                      <div {...style("max-split:col-span-full")}>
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
                            data-tooltip-if-cut
                          >
                            {subject.label}
                          </strong>
                          <small
                            {...style("flex min-w-0 justify-between gap-3 text-muted select-text")}
                          >
                            {#each detailsOf(subject) as detail}
                              <span
                                {...style("truncate min-w-0 last:max-w-full last:flex-none")}
                                data-tooltip-if-cut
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
                {:else}
                  <div
                    {...style(viewType === "list" ? "min-h-16" : "min-h-64")}
                    role="listitem"
                    aria-busy="true"
                  ></div>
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
