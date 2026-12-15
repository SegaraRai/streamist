<script lang="ts">
  import { style, type StyleProps } from "stillwind/svelte";

  import { placeholderArtworkDataUri } from "#lib/theme/placeholder-artwork.ts";

  let {
    id,
    class: className,
    style: inline,
  }: StyleProps & {
    id: string;
  } = $props();
</script>

<img
  {...style(
    "flex-none rounded-account select-none",
    style.forward({ class: className, style: inline }),
  )}
  src={placeholderArtworkDataUri("account", id)}
  alt=""
  ondragstart={(event) => {
    event.preventDefault();
  }}
/>
