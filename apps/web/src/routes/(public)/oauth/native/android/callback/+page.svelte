<script lang="ts">
  import { style } from "stillwind/svelte";
</script>

<svelte:head>
  <title>Return to Streamist</title>
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<main {...style("grid min-h-svh p-6 place-items-center bg-canvas")}>
  <section
    {...style(
      "w-full max-w-lg p-8 text-center bg-surface rounded-3xl border border-line shadow-2xl",
    )}
  >
    <div {...style("flex justify-center text-4xl text-accent-text")}>
      <span {...style("icon-lucide--smartphone")}></span>
    </div>
    <h1 {...style("mt-5 text-2xl font-semibold")}>Open Streamist to finish signing in</h1>
    <p {...style("mt-3 text-muted leading-relaxed")}>
      This link should return to the Android app automatically. If it stayed in the browser, install
      the signed Streamist app or enable “Open supported links” for Streamist, then retry sign-in.
    </p>
  </section>
</main>
