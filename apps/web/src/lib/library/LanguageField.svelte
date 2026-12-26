<script lang="ts">
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { LANGUAGE_TAG_MAX_LENGTH } from "@streamist/core/text";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";

  // The languages a library is most likely in; any other tag can be typed.
  const SUGGESTED = ["ja", "en", "zh-Hans", "zh-Hant", "ko"] as const;

  const app = useApp();

  let {
    id,
    value = $bindable(""),
    inherited,
  }: {
    id: string;
    /** A BCP 47 tag, or empty to leave it to `inherited` or to the guess. */
    value: string;
    /** What an empty value means, such as the album's language for one of its tracks. */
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
  {$t`Language`}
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
