<script lang="ts">
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { LANGUAGE_TAG_MAX_LENGTH } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  // Common library languages suggested in the datalist; users may type any BCP 47 tag.
  const SUGGESTED = ["ja", "en", "zh-Hans", "zh-Hant", "ko"] as const;

  const app = useApp();

  let {
    id,
    label,
    value = $bindable(""),
    inherited,
  }: {
    id: string;
    /** Names whose language it is, as "Language" alone reads like that of the lyrics. */
    label: string;
    /** BCP 47 language tag, or empty string to inherit from parent or auto-detect. */
    value: string;
    /** Inherited language tag used when `value` is empty (e.g. an album's language for a track). */
    inherited?: string | null | undefined;
  } = $props();

  const names = $derived.by(() => {
    try {
      return new Intl.DisplayNames(app.user?.locale ?? DEFAULT_LOCALE, {
        type: "language",
      });
    } catch {
      return null;
    }
  });

  const nameOf = (tag: string) => {
    try {
      return names?.of(tag) ?? tag;
    } catch {
      return tag;
    }
  };

  const placeholder = $derived(
    inherited ? $t`Same as the album (${nameOf(inherited)})` : $t`Guess from the text`,
  );
</script>

<label {...style("form-field")}>
  {label}
  <input
    {...style("form-control")}
    list={`${id}-languages`}
    maxlength={LANGUAGE_TAG_MAX_LENGTH}
    pattern={"[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*"}
    title={$t`A language tag such as ja, en or zh-Hant`}
    autocomplete="off"
    spellcheck="false"
    {placeholder}
    bind:value
  />
  <datalist id={`${id}-languages`}>
    {#each SUGGESTED as tag (tag)}
      <option value={tag}>{nameOf(tag)}</option>
    {/each}
  </datalist>
</label>
