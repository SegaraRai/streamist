<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";
  import type { Snippet } from "svelte";

  import Wordmark from "#lib/ui/Wordmark.svelte";

  let { children }: { children: Snippet } = $props();
</script>

<main {...style("grid min-h-svh grid-cols-[1.15fr_0.85fr] max-shell:grid-cols-1")}>
  <section
    {...style(
      "sticky top-0 flex overflow-hidden min-h-svh p-login-hero flex-col justify-between self-start text-white bg-login-canvas max-shell:hidden",
    )}
  >
    <!-- Wider than the panel, so that the tilted row runs off both of its sides. In a low window
         it shrinks, as the heading does, to stay clear of the text. -->
    <div
      aria-hidden="true"
      {...style(
        "absolute inset-x-[-10%] top-[min(36%,45svh-4.5rem)] flex h-[clamp(4rem,40svh-8rem,12rem)] items-center -translate-y-1/2 -rotate-12 login-bar-track",
      )}
    >
      {#each Array.from({ length: 64 }) as _, i}
        <span
          {...style("h-(--height) flex-1 bg-login-bar", {
            "--height": `${12 + 86 * Math.abs(Math.sin(i * 0.36) * Math.cos(i * 0.15))}%`,
          })}
        ></span>
      {/each}
    </div>
    <div {...style("z-1 flex items-center gap-2.5 text-xl font-bold")}>
      <Wordmark />
    </div>
    <div {...style("z-1 max-w-login-copy")}>
      <span {...style("section-eyebrow")}>
        {$t`Your music. Still yours.`}
      </span>
      <h1
        {...style(
          "text-[clamp(2.25rem,min(6vw,14svh-2rem),6.5rem)]/[0.95] font-semibold tracking-[-0.055em]",
        )}
      >
        {$t`A quiet home for everything you listen to.`}
      </h1>
      <p {...style("mt-6 max-w-description text-lg text-white/70 leading-relaxed")}>
        {$t`Private, lossless, and available wherever you happen to be.`}
      </p>
    </div>
  </section>
  <section {...style("grid p-8 place-items-center bg-canvas")}>
    {@render children()}
  </section>
</main>
