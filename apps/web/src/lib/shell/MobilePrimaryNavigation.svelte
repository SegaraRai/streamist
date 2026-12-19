<script lang="ts">
  import { page } from "$app/state";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useClient } from "#lib/client-context.svelte.ts";

  const client = useClient();

  const currentRoute = $derived(client.route(page.url.pathname));

  const destinations = $derived([
    {
      href: "/",
      label: $t`Home`,
      icon: style("icon-lucide--house"),
      paths: ["/"],
    },
    {
      href: "/search",
      label: $t`Search`,
      icon: style("icon-lucide--search"),
      paths: ["/search"],
    },
    {
      href: "/tracks",
      label: $t`Library`,
      icon: style("icon-lucide--library-big"),
      paths: ["/tracks", "/albums", "/artists", "/playlists"],
    },
  ]);

  function active(paths: readonly string[]): boolean {
    return paths.some((path) =>
      path === "/" ? currentRoute === path : currentRoute.startsWith(path),
    );
  }
</script>

<nav
  {...style(
    "fixed right-0 bottom-0 left-0 z-80 hidden grid-cols-3 bg-topbar border-line border-t backdrop-blur-2xl mobile-primary-nav max-shell:grid",
  )}
  aria-label={$t`Primary navigation`}
>
  {#each destinations as destination}
    <a
      {...style(
        "grid min-h-16 px-2 py-1 place-items-center content-center gap-1 text-[0.68rem] text-muted font-medium aria-[current=page]:text-accent-text",
      )}
      href={client.href(destination.href)}
      aria-current={active(destination.paths) ? "page" : undefined}
    >
      <span {...style(destination.icon, "text-[1.35rem]")}></span>
      <span>{destination.label}</span>
    </a>
  {/each}
</nav>
