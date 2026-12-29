<script lang="ts" generics="Order extends string">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  let {
    value,
    options,
    onselect,
  }: {
    value: Order;
    options: readonly {
      value: Order;
      label: string;
    }[];
    onselect: (order: Order) => void;
  } = $props();
</script>

<!--
  The control fills its parent, which is as wide as the longest option. On mobile, `PageIntro`
  reverses its actions; the order keeps this one at the leading edge there too.
-->
<div {...style("flex-none max-split:order-1")}>
  <select
    {...style("form-control")}
    aria-label={$t`Sort by`}
    {value}
    onchange={(event) => {
      const chosen = options.find((option) => option.value === event.currentTarget.value);
      if (chosen) {
        onselect(chosen.value);
      }
    }}
  >
    {#each options as option (option.value)}
      <option value={option.value}>{option.label}</option>
    {/each}
  </select>
</div>
