<script lang="ts">
  import { goto } from "$app/navigation";
  import type { MessageDescriptor } from "@lingui/core";
  import { msg, t, Trans } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import ConnectAgent from "#lib/agents/ConnectAgent.svelte";
  import { logout } from "#lib/api.ts";
  import { addPasskey } from "#lib/auth.ts";
  import { applyLocale, storedLocale } from "#lib/i18n.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import MediaFolderRow from "#lib/offline/MediaFolderRow.svelte";
  import { formatBytes } from "#lib/offline/offline-space.ts";
  import { defaultPlaybackDeviceName } from "#lib/playback/device.ts";
  import { dateDisplay, formatDay, formatMoment } from "#lib/settings/dates.ts";
  import GrantPermissions from "#lib/settings/GrantPermissions.svelte";
  import RenameForm from "#lib/settings/RenameForm.svelte";
  import {
    getGrants,
    getSessions,
    getPasskeys,
    getUsage,
    deletePasskey,
    renameGrant,
    renamePasskey,
    revokeGrant,
    revokeSession,
    updateAccount,
    type AccountGrant,
    type AccountSession,
    type AccountPasskey,
    type AccountUsage,
  } from "#lib/settings/settings.ts";
  import SettingsSection from "#lib/settings/SettingsSection.svelte";
  import { getSignins } from "#lib/settings/signins.remote.ts";
  import PageIntro from "#lib/shell/PageIntro.svelte";
  import { useApp } from "#lib/state.svelte.ts";
  import TagManager from "#lib/tags/TagManager.svelte";
  import {
    applyAccentColor,
    applyTheme,
    defaultAccentColor,
    defaultLightAccentColor,
    parseAccentColor,
    storedAccentColor,
    storedTheme,
    type Theme,
  } from "#lib/theme/theme.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import ConfirmDialog from "#lib/ui/ConfirmDialog.svelte";
  import { platform, switchAccount } from "#platform/client";

  const app = useApp();
  const client = app.client;

  const nativeClient = platform === "native";

  const bytes = (value: number) => formatBytes(value, app.user?.locale);

  const data = $derived(await getAppData());
  const dates = $derived(dateDisplay(app.user?.locale, data.timeZone));
  const viewer = $derived(app.user ?? data.session?.user ?? null);

  let displayName = $state(untrack(() => data.session?.user.displayName ?? ""));
  let locale = $state(
    untrack(() => data.session?.user.locale ?? (storedLocale() === "ja" ? "ja-JP" : "en")),
  );
  let message = $state<{ text: MessageDescriptor; failed: boolean } | null>(null);
  let accountDataFailed = $state(false);
  // Rendered with the page; the page reads them again once it runs.
  const signins = $derived(await getSignins());
  let sessions = $state<AccountSession[] | null>(untrack(() => signins?.sessions ?? null));
  let usage = $state<AccountUsage | null>(untrack(() => signins?.usage ?? null));
  let deleteDialog = $state<HTMLDialogElement>();
  let selectedPasskey = $state<AccountPasskey>();
  let passkeys = $state<AccountPasskey[] | null>(untrack(() => signins?.passkeys ?? null));
  let grants = $state<AccountGrant[] | null>(untrack(() => signins?.grants ?? null));
  let clearDialog = $state<HTMLDialogElement>();
  /**
   * What this browser may still store, as it estimates it; the apps keep music in a folder whose
   * free space the page does not read, so they show none.
   */
  let deviceFree = $state<number | null>(null);
  $effect(() => {
    // Saving or removing music changes it.
    void app.offline.bytes;
    if (platform !== "web" || !("storage" in navigator) || !navigator.storage.estimate) {
      return;
    }
    navigator.storage.estimate().then(
      ({ quota, usage: used }) => {
        deviceFree = quota === undefined ? null : Math.max(0, quota - (used ?? 0));
      },
      () => {
        deviceFree = null;
      },
    );
  });
  const libraryMetrics = $derived([
    { label: $t`Originals`, value: usage ? bytes(usage.sourceBytes) : null },
    { label: $t`Converted`, value: usage ? bytes(usage.variantBytes) : null },
    { label: $t`Albums`, value: usage ? app.formatCount(usage.entities.album ?? 0) : null },
    { label: $t`Tracks`, value: usage ? app.formatCount(usage.entities.track ?? 0) : null },
    { label: $t`Artists`, value: usage ? app.formatCount(usage.entities.artist ?? 0) : null },
    { label: $t`Playlists`, value: usage ? app.formatCount(usage.entities.playlist ?? 0) : null },
  ]);
  let signOutDialog = $state<HTMLDialogElement>();
  let signOutBrowserDialog = $state<HTMLDialogElement>();
  let selectedSession = $state<AccountSession>();
  let renamingId = $state<string | null>(null);
  let revokeGrantDialog = $state<HTMLDialogElement>();
  let selectedGrant = $state<AccountGrant>();
  // The name arrives once the page connects; an edit replaces it until it is saved.
  let editedDeviceName = $state<string | null>(null);
  const playbackDeviceName = $derived(editedDeviceName ?? app.player.deviceName);
  let theme = $state<Theme>("system");
  let accentColor = $state(defaultAccentColor);
  const accentInputValue = $derived(parseAccentColor(accentColor) ?? defaultAccentColor);
  let loadedAccountUserId = $state<string | null>(null);
  const accountId = $derived(
    app.library.source === "fixture" ? `fixture:${app.fixtureProfile}` : (viewer?.id ?? "account"),
  );
  const playbackStatus = $derived(
    app.player.hub.connection === "connected"
      ? $t`Connected`
      : app.player.hub.connection === "connecting"
        ? $t`Connecting…`
        : $t`Disconnected`,
  );

  function effectiveDefaultAccent(): string {
    const light =
      theme === "light" ||
      (theme === "system" &&
        typeof matchMedia !== "undefined" &&
        matchMedia("(prefers-color-scheme: light)").matches);
    return light ? defaultLightAccentColor : defaultAccentColor;
  }

  function resetAccent() {
    applyAccentColor(null);
    accentColor = effectiveDefaultAccent();
  }

  function changeAccentColor(event: Event) {
    const value = parseAccentColor((event.currentTarget as HTMLInputElement).value);
    if (!value) {
      return;
    }
    accentColor = value;
    applyAccentColor(value);
  }

  function syncAccentInput(node: HTMLInputElement, value: string) {
    const update = (next: string) => {
      const parsed = parseAccentColor(next) ?? defaultAccentColor;
      if (node.value !== parsed) {
        node.value = parsed;
      }
    };
    update(value);
    return { update };
  }

  $effect(() => {
    if (app.activeProfile?.kind === "managed") {
      void goto(client.href("/"));
    }
    if (app.user && loadedAccountUserId !== app.user.id) {
      loadedAccountUserId = app.user.id;
      displayName = app.user.displayName;
      locale = app.user.locale;
      void loadAccountData();
    }
    locale = app.user?.locale ?? locale;
    theme = storedTheme();
    accentColor = storedAccentColor() ?? untrack(effectiveDefaultAccent);
  });

  // A success says its part and goes; a failure stays until it is read.
  $effect(() => {
    if (message && !message.failed) {
      const timer = setTimeout(() => {
        message = null;
      }, 5000);
      return () => {
        clearTimeout(timer);
      };
    }
  });

  async function run(action: () => Promise<void>, success: MessageDescriptor) {
    message = null;
    try {
      await action();
      message = {
        text: success,
        failed: false,
      };
    } catch {
      message = {
        text: msg`The operation failed`,
        failed: true,
      };
    }
  }

  async function loadAccountData() {
    accountDataFailed = false;
    try {
      [sessions, usage, passkeys, grants] = await Promise.all([
        getSessions(client),
        getUsage(client),
        getPasskeys(client),
        getGrants(client),
      ]);
    } catch {
      accountDataFailed = true;
      message = {
        text: msg`The operation failed`,
        failed: true,
      };
    }
  }

  // What the library stores changes with it, here or on another device: read it again then.
  // Changes in a burst, such as an import, are read once they settle.
  let usageShownFor: unknown = null;
  $effect(() => {
    const shown = app.library.snapshot;
    if (app.library.status !== "ready") {
      return;
    }
    if (usageShownFor === null || usageShownFor === shown) {
      // The library the page opened with: its usage came with the page.
      usageShownFor = shown;
      return;
    }
    usageShownFor = shown;
    const timer = setTimeout(() => {
      getUsage(client).then(
        (value) => {
          usage = value;
        },
        () => {
          // The next change reads it again.
        },
      );
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  });

  function browserName({ userAgent }: AccountSession): string {
    return userAgent ? defaultPlaybackDeviceName("web", userAgent) : $t`Unknown browser`;
  }

  async function signOut() {
    message = null;
    try {
      if (app.user) {
        app.offline.stop();
        await logout(client, app.user.id);
      }
    } catch {
      message = {
        text: msg`The operation failed`,
        failed: true,
      };
      return;
    }
    app.clearSession();
    if (nativeClient) {
      window.location.replace("/login");
      return;
    }
    await goto("/login");
  }

  async function saveAccount() {
    message = null;
    try {
      if (app.library.source !== "fixture") {
        await updateAccount(client, {
          displayName,
          locale,
        });
      }
      if (app.user) {
        app.user = {
          ...app.user,
          displayName,
          locale,
        };
      }
      applyLocale(locale);
      message = {
        text: msg`Account updated`,
        failed: false,
      };
    } catch {
      message = {
        text: msg`The operation failed`,
        failed: true,
      };
    }
  }
</script>

{#snippet listPlaceholder()}
  <p {...style("settings-empty")}>
    {accountDataFailed ? $t`Could not load this list.` : $t`Loading…`}
  </p>
{/snippet}

<svelte:head><title>{$t`Settings`} · Streamist</title></svelte:head>

<div {...style("page-container page-container-narrow")}>
  <PageIntro
    title={$t`Settings`}
    description={$t`Your account, this device, and offline storage.`}
  />

  {#if message}
    <div
      {...style(
        "sticky top-20 z-20 flex mb-4 px-4 py-3 items-center gap-3 bg-raised rounded-ui-sm border border-line shadow-2xl data-[failed=true]:text-danger max-sm:top-17",
      )}
      data-failed={message.failed}
      role="status"
    >
      <span
        {...style(
          message.failed
            ? "icon-lucide--circle-alert flex-none"
            : "icon-lucide--check flex-none text-accent-text",
        )}
      ></span>
      <span {...style("min-w-0 flex-1 select-text")}>
        {$t(message.text)}
      </span>
      <button
        {...style("flex-none button-icon")}
        type="button"
        aria-label={$t`Close`}
        onclick={() => {
          message = null;
        }}
      >
        <span {...style("icon-lucide--x")}></span>
      </button>
    </div>
  {/if}

  <section {...style("select-text settings-card")}>
    <header {...style("flex px-1 py-5 items-center gap-4")}>
      <Avatar {...style("size-15")} id={accountId} />
      <div {...style("flex-1")}>
        <h2>
          {viewer?.displayName ?? $t`Streamist user`}
        </h2>
        <p {...style("settings-row-description")}>
          @{viewer?.username}
        </p>
      </div>
    </header>
    <form
      {...style("grid px-1 pb-5 items-end gap-4 sm:grid-cols-[1fr_1fr_auto]")}
      onsubmit={(event) => {
        event.preventDefault();
        void saveAccount();
      }}
    >
      <label {...style("form-field")}>
        {$t`Display name`}
        <input
          {...style("form-control")}
          required
          maxlength="512"
          placeholder={app.library.source === "fixture" ? $t`Local preview` : undefined}
          bind:value={displayName}
        />
      </label>
      <label {...style("form-field")}>
        {$t`Language`}
        <select {...style("form-control")} bind:value={locale}>
          <option value="ja-JP">日本語</option>
          <option value="en">English</option>
        </select>
      </label>
      <button {...style("button-secondary")} type="submit">
        {$t`Save account information`}
      </button>
    </form>

    {#if app.instanceOwner}
      <a
        {...style(
          "flex p-5 items-center gap-3 border-line border-t select-none hover:bg-current/5",
        )}
        href={client.href("/instance")}
      >
        <span {...style("icon-lucide--users flex-none text-lg text-muted")}></span>
        <span {...style("flex-1")}>
          <strong>
            {$t`Members and invitations`}
          </strong>
          <span {...style("block settings-row-description")}>
            {$t`See who uses this Streamist and invite someone new.`}
          </span>
        </span>
        <span {...style("icon-lucide--chevron-right flex-none text-muted")}></span>
      </a>
    {/if}
  </section>

  <SettingsSection
    id="this-device"
    title={$t`This device`}
    description={$t`Preferences stored only in this browser on this device.`}
  >
    <div {...style("grid settings-card")}>
      <form
        {...style("settings-preference")}
        onsubmit={(event) => {
          event.preventDefault();
          app.player.renameDevice(playbackDeviceName);
          editedDeviceName = null;
        }}
      >
        <label {...style("settings-preference-copy")} for="playback-device-name">
          <strong>
            {$t`Device name`}
          </strong>
          <small {...style("settings-preference-description")}>
            {$t`Your other devices list this one by this name, and can play on it or control it while it plays.`}
          </small>
          <small {...style("text-xs text-muted")}>
            {playbackStatus}
          </small>
        </label>
        <span {...style("flex items-center justify-end gap-2 max-sm:justify-start")}>
          <input
            {...style(
              "min-h-10 w-56 min-w-0 px-3 py-2 bg-raised rounded-ui-sm border border-line max-sm:w-auto max-sm:flex-1",
            )}
            id="playback-device-name"
            maxlength="80"
            required
            value={playbackDeviceName}
            oninput={(event) => {
              editedDeviceName = event.currentTarget.value;
            }}
          />
          <button
            {...style("button-secondary")}
            type="submit"
            disabled={!playbackDeviceName.trim() ||
              playbackDeviceName.trim() === app.player.deviceName}
          >
            {$t`Rename`}
          </button>
        </span>
      </form>
      <label {...style("settings-preference")}>
        <span {...style("settings-preference-copy")}>
          <strong>{$t`Theme`}</strong>
          <small {...style("settings-preference-description")}>
            {$t`Choose how Streamist looks on this device.`}
          </small>
        </span>
        <select
          {...style("settings-preference-control")}
          bind:value={theme}
          onchange={() => {
            applyTheme(theme);
            if (!storedAccentColor()) {
              accentColor = effectiveDefaultAccent();
            }
          }}
        >
          <option value="system">{$t`System`}</option>
          <option value="light">{$t`Light`}</option>
          <option value="dark">{$t`Dark`}</option>
        </select>
      </label>
      <label {...style("settings-preference")}>
        <span {...style("settings-preference-copy")}>
          <strong>
            {$t`Accent color`}
          </strong>
          <small {...style("settings-preference-description")}>
            {$t`Personalize controls and highlights on this device.`}
          </small>
        </span>
        <span {...style("flex items-center justify-end gap-2 max-sm:justify-start")}>
          <input
            use:syncAccentInput={accentInputValue}
            {...style("size-10 p-1 bg-raised rounded-full border border-line cursor-pointer")}
            type="color"
            aria-label={$t`Accent color`}
            oninput={changeAccentColor}
          />
          <button {...style("button-secondary")} type="button" onclick={resetAccent}>
            {$t`Restore default`}
          </button>
        </span>
      </label>
      <label {...style("settings-preference")}>
        <span {...style("settings-preference-copy")}>
          <strong>
            {$t`Playback quality`}
          </strong>
          <small {...style("settings-preference-description")}>
            {$t`Choose the default stream for playback on this device.`}
          </small>
        </span>
        <select
          {...style("settings-preference-control")}
          value={app.player.quality}
          onchange={(event) => {
            void app.player.setQuality(event.currentTarget.value);
          }}
        >
          <option value="auto">{$t`Auto`}</option>
          <option value="low">{$t`Data saver`}</option>
          <option value="high">{$t`Best quality`}</option>
        </select>
      </label>
      {#if app.imports.canConvertLocally}
        <label {...style("settings-preference")}>
          <span {...style("settings-preference-copy")}>
            <strong>
              {$t`Where to convert imports`}
            </strong>
            <small {...style("settings-preference-description")}>
              {$t`This computer does it without using the server's resources, and takes files longer than four hours. It converts while Streamist is open and goes on the next time you open it.`}
            </small>
          </span>
          <select
            {...style("settings-preference-control")}
            value={app.imports.place}
            onchange={(event) => {
              app.imports.place = event.currentTarget.value === "local" ? "local" : "cloud";
            }}
          >
            <option value="cloud">{$t`Server`}</option>
            <option value="local">{$t`This computer`}</option>
          </select>
        </label>
      {/if}
      <div {...style("settings-preference")}>
        <label {...style("settings-preference-copy")} for="keyboard-shortcuts">
          <strong>
            {$t`Keyboard shortcuts`}
          </strong>
          <small {...style("settings-preference-description")}>
            {$t`Control playback and open pages with single keys on this device.`}
          </small>
        </label>
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            app.shortcuts.listOpen = true;
          }}
        >
          {$t`View list`}
        </button>
        <select
          {...style("settings-preference-control")}
          id="keyboard-shortcuts"
          value={app.shortcuts.enabled ? "on" : "off"}
          onchange={(event) => {
            app.shortcuts.enabled = event.currentTarget.value === "on";
          }}
        >
          <option value="on">{$t`On`}</option>
          <option value="off">{$t`Off`}</option>
        </select>
      </div>
    </div>
  </SettingsSection>

  <SettingsSection
    id="library"
    title={$t`Library`}
    description={$t`What your library holds on the server.`}
  >
    <dl {...style("grid px-1 py-5 grid-cols-3 gap-4 settings-card max-sm:grid-cols-2")}>
      {#each libraryMetrics as metric (metric.label)}
        <div {...style("grid gap-1.5")}>
          <dt {...style("text-xs text-muted")}>
            {metric.label}
          </dt>
          <dd {...style("text-xl font-bold tabular-nums")}>
            {metric.value ?? $t`Not loaded`}
          </dd>
        </div>
      {/each}
    </dl>
  </SettingsSection>

  <SettingsSection
    id="offline"
    title={$t`Offline & storage`}
    description={$t`Your library is always kept on this device. Save music offline from its action menu.`}
  >
    <div {...style("settings-list")}>
      <div {...style("settings-row")}>
        <span {...style("settings-icon")}>
          <span {...style("icon-lucide--hard-drive")}></span>
        </span>
        <div {...style("settings-row-content")}>
          <strong>
            {$t`This device`}
          </strong>
          <p {...style("tabular-nums settings-row-description")}>
            {deviceFree === null
              ? $t`${app.formatCount(app.offline.count)} tracks saved offline · ${bytes(app.offline.bytes)}`
              : $t`${app.formatCount(app.offline.count)} tracks saved offline · ${bytes(app.offline.bytes)} · ${bytes(deviceFree)} free`}
          </p>
          {#if deviceFree !== null}
            <!-- The share of what this device could still hold that saved music takes. -->
            <div
              {...style("overflow-hidden mt-2 h-1.5 max-w-sm bg-line rounded-full")}
              aria-hidden="true"
            >
              <div
                {...style("h-full w-(--share) bg-accent rounded-full", {
                  "--share": `${Math.min(100, (app.offline.bytes / Math.max(1, app.offline.bytes + deviceFree)) * 100)}%`,
                })}
              ></div>
            </div>
          {/if}
        </div>
      </div>
      {#if app.offline.progress}
        {@const { done, total } = app.offline.progress}
        <div {...style("settings-row")}>
          <span {...style("settings-icon")}>
            <span {...style("icon-lucide--download")}></span>
          </span>
          <div {...style("settings-row-content")}>
            <strong>
              {$t`Saving offline`}
            </strong>
            <p {...style("tabular-nums settings-row-description")}>
              {app.online
                ? $t`${app.formatCount(done)} of ${app.formatCount(total)} tracks saved`
                : $t`${app.formatCount(done)} of ${app.formatCount(total)} tracks saved. The rest follow when you are online.`}
            </p>
          </div>
          <button
            {...style("button-secondary button-fit")}
            type="button"
            onclick={() => {
              void app.offline.cancel();
            }}
          >
            {$t`Stop`}
          </button>
        </div>
      {/if}
      <MediaFolderRow />
      <div {...style("settings-row")}>
        <span {...style("settings-icon")}>
          <span {...style("icon-lucide--trash-2")}></span>
        </span>
        <div {...style("settings-row-content")}>
          <strong>
            {$t`Remove all offline copies`}
          </strong>
          <p {...style("settings-row-description")}>
            {$t`Frees ${bytes(app.offline.bytes)}. Your library stays on this device.`}
          </p>
        </div>
        <button
          {...style("button-danger button-fit")}
          type="button"
          disabled={app.offline.count === 0 && app.offline.bytes === 0}
          onclick={() => {
            clearDialog?.showModal();
          }}
        >
          {$t`Remove`}
        </button>
      </div>
    </div>
  </SettingsSection>

  {#if app.canManageLibrary}
    <SettingsSection
      id="tags"
      title={$t`Tags`}
      description={$t`Group albums and tracks by your own labels. Tracks inherit the tags of their album.`}
    >
      <TagManager />
    </SettingsSection>
  {/if}

  <SettingsSection
    id="passkeys"
    title={$t`Passkeys`}
    description={$t`Sign in with these instead of a password.`}
  >
    {#snippet actions()}
      {#if nativeClient}
        <p {...style("max-w-xs text-sm text-muted")}>
          {$t`Add, rename, and delete passkeys from the Streamist website in your system browser.`}
        </p>
      {:else}
        <button
          {...style("flex-none button-secondary max-sm:self-start")}
          type="button"
          onclick={() =>
            void run(
              async () => {
                await addPasskey(client);
                passkeys = await getPasskeys(client);
              },
              msg`Passkey added`,
            )}
        >
          <span {...style("icon-lucide--plus flex-none")}></span>
          {$t`Add passkey`}
        </button>
      {/if}
    {/snippet}
    <div {...style("settings-list")}>
      {#if passkeys}
        {#each passkeys as passkey}
          {@const device =
            passkey.deviceType === "multiDevice"
              ? $t`Multi-device passkey`
              : passkey.deviceType === "singleDevice"
                ? $t`Single-device passkey`
                : $t`Passkey`}
          <div {...style("settings-row")}>
            <span {...style("settings-icon")}>
              <span {...style("icon-lucide--key-round")}></span>
            </span>
            {#if renamingId === passkey.id}
              <RenameForm
                value={passkey.name}
                label={$t`Passkey name`}
                maxlength={512}
                onsave={(name) =>
                  run(
                    async () => {
                      await renamePasskey(client, passkey.id, name);
                      passkeys = await getPasskeys(client);
                      renamingId = null;
                    },
                    msg`Passkey renamed`,
                  )}
                oncancel={() => {
                  renamingId = null;
                }}
              />
            {:else}
              <div {...style("settings-row-content")}>
                <strong>
                  {passkey.name}
                </strong>
                <p {...style("settings-row-description")}>
                  {device}
                </p>
              </div>
              <div {...style("settings-row-aside")}>
                {$t`Added ${formatDay(passkey.createdAt, dates)}`}
              </div>
              {#if !nativeClient}
                <div {...style("settings-row-actions")}>
                  <button
                    {...style("button-secondary")}
                    type="button"
                    onclick={() => {
                      renamingId = passkey.id;
                    }}
                  >
                    {$t`Rename`}
                  </button>
                  <button
                    {...style("button-danger button-fit")}
                    type="button"
                    onclick={() => {
                      selectedPasskey = passkey;
                      deleteDialog?.showModal();
                    }}
                  >
                    {$t`Delete`}
                  </button>
                </div>
              {/if}
            {/if}
          </div>
        {/each}
      {:else}
        {@render listPlaceholder()}
      {/if}
    </div>
  </SettingsSection>

  <SettingsSection
    id="agents"
    title={$t`AI agents`}
    description={$t`Connect an AI agent of your choice to search and organize your library. You choose what it may do when it connects.`}
  >
    <ConnectAgent />
  </SettingsSection>

  <SettingsSection
    id="connected-apps"
    title={$t`Connected apps`}
    description={$t`Apps and agents that can use your account. One that goes unused for 30 days is disconnected automatically.`}
  >
    <div {...style("settings-list")}>
      {#if grants}
        {#each grants as grant (grant.id)}
          <div {...style("settings-row")}>
            <span {...style("settings-icon")}>
              <span
                {...style(
                  {
                    CLI: "icon-lucide--terminal",
                    MCP: "icon-lucide--server",
                    Windows: "icon-lucide--laptop",
                    Android: "icon-lucide--smartphone",
                  }[grant.client.platform],
                )}
              ></span>
            </span>
            {#if renamingId === grant.id}
              <RenameForm
                value={grant.name ?? ""}
                label={$t`App name`}
                maxlength={80}
                placeholder={grant.client.name}
                required={false}
                onsave={(name) =>
                  run(
                    async () => {
                      await renameGrant(client, grant.id, name || null);
                      grants = await getGrants(client);
                      renamingId = null;
                    },
                    msg`App renamed`,
                  )}
                oncancel={() => {
                  renamingId = null;
                }}
              />
            {:else}
              <div {...style("settings-row-content")}>
                <span {...style("flex flex-wrap items-baseline gap-x-2 gap-y-1")}>
                  <strong>
                    {grant.name ?? grant.client.name}
                  </strong>
                  {#if grant.name}
                    <span {...style("text-sm text-muted")}>
                      {grant.client.name}
                    </span>
                  {/if}
                  {#if grant.client.host}
                    <span {...style("text-sm text-muted")}>
                      {grant.client.host}
                    </span>
                  {/if}
                  {#if grant.current}
                    <span {...style("badge")}>
                      {$t`This app`}
                    </span>
                  {/if}
                </span>
                <div {...style("mt-1.5")}>
                  <GrantPermissions id={`grant-permissions-${grant.id}`} scopes={grant.scopes} />
                </div>
              </div>
              {#if !grant.current}
                <div {...style("settings-row-aside")}>
                  {$t`Last active ${formatMoment(grant.lastUsedAt, dates)}`}
                </div>
              {/if}
              <div {...style("settings-row-actions")}>
                <button
                  {...style("button-secondary")}
                  type="button"
                  onclick={() => {
                    renamingId = grant.id;
                  }}
                >
                  {$t`Rename`}
                </button>
                {#if !grant.current}
                  <button
                    {...style("button-danger button-fit")}
                    type="button"
                    onclick={() => {
                      selectedGrant = grant;
                      revokeGrantDialog?.showModal();
                    }}
                  >
                    {$t`Disconnect`}
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {:else}
          <p {...style("settings-empty")}>
            {$t`No connected apps.`}
          </p>
        {/each}
      {:else}
        {@render listPlaceholder()}
      {/if}
    </div>
  </SettingsSection>

  <SettingsSection
    id="signed-in-devices"
    title={$t`Signed-in browsers`}
    description={$t`Browsers signed in to your account.`}
  >
    <div {...style("settings-list")}>
      {#if sessions}
        {#each sessions as session}
          <div {...style("settings-row")}>
            <span {...style("settings-icon")}>
              <span
                {...style(
                  /Android|iPhone|iPad/u.test(session.userAgent ?? "")
                    ? "icon-lucide--smartphone"
                    : "icon-lucide--monitor",
                )}
              ></span>
            </span>
            <div {...style("settings-row-content")}>
              <span {...style("flex flex-wrap items-center gap-2")}>
                <strong title={session.userAgent}>
                  {browserName(session)}
                </strong>
                {#if session.current}
                  <span {...style("badge")}>{$t`This device`}</span>
                {/if}
              </span>
            </div>
            <div {...style("settings-row-aside")}>
              {$t`Last active ${formatMoment(session.lastSeenAt, dates)}`}
            </div>
            {#if !session.current}
              <button
                {...style("button-danger button-fit")}
                type="button"
                onclick={() => {
                  selectedSession = session;
                  signOutBrowserDialog?.showModal();
                }}
              >
                {$t`Sign out`}
              </button>
            {/if}
          </div>
        {:else}
          <p {...style("settings-empty")}>
            {$t`No browsers are signed in.`}
          </p>
        {/each}
      {:else}
        {@render listPlaceholder()}
      {/if}
    </div>
  </SettingsSection>

  <div {...style("flex flex-wrap items-center gap-3")}>
    {#if nativeClient}
      <button
        {...style("button-secondary button-fit")}
        type="button"
        onclick={() => {
          void switchAccount();
        }}
      >
        <span {...style("icon-lucide--users text-lg")}></span>
        {$t`Switch or add account`}
      </button>
    {/if}
    <button
      {...style("button-danger button-fit")}
      type="button"
      onclick={() => {
        signOutDialog?.showModal();
      }}
    >
      <span {...style("icon-lucide--log-out text-lg")}></span>
      {$t`Sign out`}
    </button>
  </div>
</div>

<ConfirmDialog
  bind:element={clearDialog}
  labelledby="clear-downloads-title"
  title={$t`Remove offline copies?`}
  message={$t`Tracks saved offline are removed from this device. They stay in your library.`}
  confirmLabel={$t`Clear`}
  danger
  onconfirm={async () => {
    await run(() => app.offline.clear(), msg`Offline copies removed`);
  }}
/>

<ConfirmDialog
  bind:element={signOutDialog}
  labelledby="sign-out-title"
  title={$t`Sign out of Streamist?`}
  message={$t`Music saved offline and changes that have not been sent yet are removed from this device. Your library stays on the server.`}
  confirmLabel={$t`Sign out`}
  danger
  onconfirm={signOut}
/>

<ConfirmDialog
  bind:element={signOutBrowserDialog}
  labelledby="sign-out-browser-title"
  title={$t`Sign out this browser?`}
  confirmLabel={$t`Sign out`}
  danger
  onconfirm={async () => {
    const session = selectedSession;
    if (!session) {
      return;
    }
    await run(
      async () => {
        await revokeSession(client, session.id);
        sessions = sessions?.filter(({ id }) => id !== session.id) ?? null;
      },
      msg`Browser signed out`,
    );
  }}
>
  {#snippet message()}
    {#if selectedSession}
      <Trans>
        “<strong>{browserName(selectedSession)}</strong>” has to sign in again with a passkey.
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>

<ConfirmDialog
  bind:element={revokeGrantDialog}
  labelledby="revoke-grant-title"
  title={$t`Disconnect this app?`}
  confirmLabel={$t`Disconnect`}
  danger
  onconfirm={async () => {
    const grant = selectedGrant;
    if (!grant) {
      return;
    }
    // This app's own grant has no Disconnect button: Sign out ends it.
    await run(
      async () => {
        await revokeGrant(client, grant.id);
        grants = grants?.filter(({ id }) => id !== grant.id) ?? null;
      },
      msg`App disconnected`,
    );
  }}
>
  {#snippet message()}
    {#if selectedGrant}
      <Trans>
        “<strong>{selectedGrant.name ?? selectedGrant.client.name}</strong>” can no longer use your
        account. You can connect it again later.
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>

<ConfirmDialog
  bind:element={deleteDialog}
  labelledby="delete-passkey-title"
  title={$t`Delete passkey?`}
  confirmLabel={$t`Delete`}
  danger
  onconfirm={async () => {
    const passkey = selectedPasskey;
    if (!passkey) {
      return;
    }
    await run(
      async () => {
        await deletePasskey(client, passkey.id);
        passkeys = await getPasskeys(client);
      },
      msg`Passkey deleted`,
    );
  }}
>
  {#snippet message()}
    {#if selectedPasskey}
      <Trans>
        Delete “<strong>{selectedPasskey.name}</strong>”?
      </Trans>
    {/if}
  {/snippet}
</ConfirmDialog>
