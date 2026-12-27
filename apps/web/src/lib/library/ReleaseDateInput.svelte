<script lang="ts">
  import { releaseDateFromText } from "@streamist/core/library";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  /**
   * Release date input supporting year (`2001`), year-month (`2001-02`), or full date
   * (`2001-02-03`). Sets custom validity to prevent form submission on invalid dates.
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
