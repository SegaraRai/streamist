<script lang="ts">
  import { releaseDateFromText } from "@streamist/core/library";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  /**
   * A release date typed as precisely as it is known: `2001`, `2001-02` or `2001-02-03`. The form
   * cannot be sent while the text is not a date.
   */
  let {
    value = $bindable(""),
    placeholder = "YYYY-MM-DD",
  }: {
    value?: string;
    placeholder?: string | undefined;
  } = $props();

  let input = $state<HTMLInputElement>();

  $effect(() => {
    input?.setCustomValidity(
      !value.trim() || releaseDateFromText(value)
        ? ""
        : $t`Enter a year, a year and month, or a date`,
    );
  });
</script>

<input
  bind:this={input}
  {...style("form-control")}
  inputmode="numeric"
  maxlength="10"
  pattern={"\\d{4}([\\-\\/.]\\d{1,2}([\\-\\/.]\\d{1,2})?)?"}
  {placeholder}
  bind:value
/>
