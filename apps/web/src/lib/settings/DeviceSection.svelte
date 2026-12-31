<script lang="ts">
  import { DEVICE_NAME_MAX_LENGTH } from "@streamist/core/text";
  import type { Normalization } from "@streamist/player";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Attachment } from "svelte/attachments";

  import { useApp } from "#lib/state.svelte.ts";
  import { parseAccentColor } from "#lib/theme/theme-colors.ts";
  import { defaultAccentColor, type Theme } from "#lib/theme/theme.ts";
  import { platform } from "#platform/client";

  import ClosingRow from "./ClosingRow.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  const app = useApp();

  // Local draft overriding the saved device name while editing.
  let editedDeviceName = $state<string | null>(null);

  const playbackDeviceName = $derived(editedDeviceName ?? app.player.deviceName);
  const accentInputValue = $derived(app.device.values.accentColor ?? defaultAccentColor);
  const playbackStatus = $derived(
    app.player.hub.accountConnection === "connected"
      ? $t`Connected`
      : app.player.hub.accountConnection === "connecting"
        ? $t`Connecting…`
        : $t`Disconnected`,
  );
  const accentPresets = $derived([
    { color: defaultAccentColor, label: $t`Blue`, isDefault: true },
    { color: "#14b8a6", label: $t`Teal`, isDefault: false },
    { color: "#10b981", label: $t`Emerald`, isDefault: false },
    { color: "#8b5cf6", label: $t`Violet`, isDefault: false },
    { color: "#f43f5e", label: $t`Rose`, isDefault: false },
    { color: "#f59e0b", label: $t`Amber`, isDefault: false },
  ]);

  function resetAccent() {
    app.device.set("accentColor", null);
  }

  function selectAccentColor(value: string) {
    const parsed = parseAccentColor(value);
    if (!parsed) {
      return;
    }
    app.device.set("accentColor", parsed);
  }

  function changeAccentColor(event: Event) {
    selectAccentColor((event.currentTarget as HTMLInputElement).value);
  }

  function syncAccentInput(value: string): Attachment<HTMLInputElement> {
    return (node) => {
      const parsed = parseAccentColor(value) ?? defaultAccentColor;
      if (node.value !== parsed) {
        node.value = parsed;
      }
    };
  }
</script>

<SettingsSection
  id="this-device"
  title={$t`This device`}
  description={
    platform === "web"
      ? $t`Preferences stored only in this browser on this device.`
      : $t`Preferences stored only on this device.`
  }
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
      <span {...style("flex items-center justify-end gap-2 max-split:justify-start")}>
        <input
          {...style(
            "min-h-10 w-56 min-w-0 px-3 py-2 bg-raised rounded-ui-sm border border-line max-split:w-auto max-split:flex-1",
          )}
          id="playback-device-name"
          maxlength={DEVICE_NAME_MAX_LENGTH}
          required
          value={playbackDeviceName}
          oninput={(event) => {
            editedDeviceName = event.currentTarget.value;
          }}
        />
        <button
          {...style("button-secondary")}
          type="submit"
          disabled={
            !playbackDeviceName.trim() || playbackDeviceName.trim() === app.player.deviceName
          }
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
        value={app.device.values.theme}
        onchange={(event) => {
          app.device.set("theme", event.currentTarget.value as Theme);
        }}
      >
        <option value="system">{$t`System`}</option>
        <option value="light">{$t`Light`}</option>
        <option value="dark">{$t`Dark`}</option>
      </select>
    </label>
    <div {...style("settings-preference")}>
      <label {...style("settings-preference-copy")} for="accent-color">
        <strong>
          {$t`Accent color`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Personalize controls and highlights on this device.`}
        </small>
      </label>
      <div {...style("flex flex-wrap items-center justify-end gap-2 max-split:justify-start")}>
        <div {...style("flex items-center gap-1.5")} role="group" aria-label={$t`Accent presets`}>
          {#each accentPresets as preset}
            <button
              {...style(
                "size-7 bg-(color:--swatch) rounded-full border border-line cursor-pointer not-motion-reduce:transition-transform actionable:hover:scale-110",
                accentInputValue === preset.color &&
                  "ring-2 ring-accent-text ring-offset-2 ring-offset-surface",
                { "--swatch": preset.color },
              )}
              type="button"
              aria-label={preset.label}
              aria-pressed={accentInputValue === preset.color}
              onclick={() => {
                if (preset.isDefault) {
                  resetAccent();
                } else {
                  selectAccentColor(preset.color);
                }
              }}
            ></button>
          {/each}
        </div>
        <input
          {@attach syncAccentInput(accentInputValue)}
          {...style("size-10 p-1 bg-raised rounded-full border border-line cursor-pointer")}
          id="accent-color"
          type="color"
          defaultValue={accentInputValue}
          aria-label={$t`Custom accent color`}
          oninput={changeAccentColor}
        />
      </div>
    </div>
    <label {...style("settings-preference")}>
      <span {...style("settings-preference-copy")}>
        <strong>
          {$t`Playback quality`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Choose the default stream for playback on this device. Tracks saved offline play at their saved quality.`}
        </small>
      </span>
      <select
        {...style("settings-preference-control")}
        value={app.player.quality}
        onchange={(event) => {
          void app.player.setQuality(event.currentTarget.value);
        }}
      >
        <option value="low">{$t`Standard (96 kbps)`}</option>
        <option value="high">{$t`High (192 kbps)`}</option>
      </select>
    </label>
    <label {...style("settings-preference")}>
      <span {...style("settings-preference-copy")}>
        <strong>
          {$t`Volume normalization`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Reduces loudness on louder tracks so songs play at a consistent volume. Auto preserves album dynamics when playing an album in order.`}
        </small>
      </span>
      <select
        {...style("settings-preference-control")}
        value={app.device.values.normalization}
        onchange={(event) => {
          app.device.set("normalization", event.currentTarget.value as Normalization);
        }}
      >
        <option value="auto">{$t`Auto`}</option>
        <option value="album">{$t`By album`}</option>
        <option value="track">{$t`By track`}</option>
        <option value="off">{$t`Off`}</option>
      </select>
    </label>
    <label {...style("settings-preference")}>
      <span {...style("settings-preference-copy")}>
        <strong>
          {$t`Gapless playback`}
        </strong>
        <small {...style("settings-preference-description")}>
          {$t`Plays one track straight into the next, as live albums and mixes are meant to be heard.`}
        </small>
      </span>
      <select
        {...style("settings-preference-control")}
        value={app.device.values.gapless ? "on" : "off"}
        onchange={(event) => {
          app.device.set("gapless", event.currentTarget.value === "on");
        }}
      >
        <option value="on">{$t`On`}</option>
        <option value="off">{$t`Off`}</option>
      </select>
    </label>
    <ClosingRow />
    {#if app.imports.canConvertLocally}
      <label {...style("settings-preference")}>
        <span {...style("settings-preference-copy")}>
          <strong>
            {$t`Where to convert imports`}
          </strong>
          <small {...style("settings-preference-description")}>
            {$t`Converts files locally without using server resources, and supports files longer than four hours. Conversion runs while Streamist is open and resumes the next time you open it.`}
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
      <span {...style("flex items-center justify-end gap-2 max-split:justify-start")}>
        <button
          {...style("button-secondary")}
          type="button"
          onclick={() => {
            app.shortcuts.listOpen = true;
          }}
        >
          {$t`View list`}
        </button>
        <!-- Match the width of the other settings select controls. -->
        <span {...style("w-48 flex-none max-split:w-auto max-split:flex-1")}>
          <select
            {...style("form-control")}
            id="keyboard-shortcuts"
            value={app.shortcuts.enabled ? "on" : "off"}
            onchange={(event) => {
              app.shortcuts.enabled = event.currentTarget.value === "on";
            }}
          >
            <option value="on">{$t`On`}</option>
            <option value="off">{$t`Off`}</option>
          </select>
        </span>
      </span>
    </div>
  </div>
</SettingsSection>
