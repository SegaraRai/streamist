<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import { untrack } from "svelte";

  import { useApp } from "#lib/state.svelte.ts";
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

  import SettingsSection from "./SettingsSection.svelte";

  const app = useApp();

  // The name arrives once the page connects; an edit replaces it until it is saved.
  let editedDeviceName = $state<string | null>(null);
  const playbackDeviceName = $derived(editedDeviceName ?? app.player.deviceName);
  let theme = $state<Theme>("system");
  let accentColor = $state(defaultAccentColor);
  const accentInputValue = $derived(parseAccentColor(accentColor) ?? defaultAccentColor);
  const playbackStatus = $derived(
    app.player.hub.connection === "connected"
      ? $t`Connected`
      : app.player.hub.connection === "connecting"
        ? $t`Connecting…`
        : $t`Disconnected`,
  );

  // What this browser stores; read once it runs.
  $effect(() => {
    theme = storedTheme();
    accentColor = storedAccentColor() ?? untrack(effectiveDefaultAccent);
  });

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
</script>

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
        <strong>
          {$t`Theme`}
        </strong>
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
