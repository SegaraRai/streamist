<script lang="ts">
  import { browser } from "$app/env";
  import { onNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { setupI18n } from "@lingui/core";
  import { setLinguiContext } from "lingui-for-svelte";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import DevDock from "#fixtures/DevDock.svelte";
  import { clientContextFor, setClientContext } from "#lib/client-context.svelte.ts";
  import {
    activateLocale,
    applyLocale,
    catalogs,
    localeFrom,
    localeStorageKey,
    storedLocale,
  } from "#lib/i18n.ts";
  import { getRequestLocale } from "#lib/i18n/locale.remote.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import {
    collectionHistoryTransitionTarget,
    detailCollectionTarget,
  } from "#lib/library/collection-view-transition.ts";
  import { isPlaybackViewTransitionRunning } from "#lib/playback/playback-view-transition.ts";
  import { AppState, setAppState } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";
  import {
    accentColorStorageKey,
    applyTheme,
    colorSchemeStorageKey,
    storedTheme,
  } from "#lib/theme/theme.ts";
  import Tooltips from "#lib/ui/Tooltips.svelte";
  import { installPlatform } from "#platform/client";

  let {
    children,
  }: {
    children: import("svelte").Snippet;
  } = $props();

  // The document belongs to the scope its URL names: native pages name an account and profile,
  // browser pages belong to the origin's session. Everything below receives it from context.
  const client = setClientContext(untrack(() => clientContextFor(page.url)));

  const app = setAppState(new AppState(client));

  if (browser) {
    installPlatform(client);
  }

  // Context must be set before the component awaits anything.
  const layoutI18n = setupI18n({
    locale: "en",
    messages: catalogs,
  });
  setLinguiContext(layoutI18n);

  // Only signed-in pages share the app data query; public and error pages have no session.
  const data = $derived(page.route.id?.startsWith("/(app)") ? await getAppData() : null);
  // Pages without an account render in the language the request asks for, on the server too.
  const requested = $derived(data ? null : await getRequestLocale());

  layoutI18n.activate(untrack(() => localeFrom(data?.session?.user.locale ?? requested)));

  // The first render, on the server too, already knows the account and its profiles.
  untrack(() => {
    if (data) {
      app.seedSession(data.session, data.profiles);
    }
  });

  onMount(() => {
    const systemScheme = matchMedia("(prefers-color-scheme: light)");
    const updateSystemTheme = () => {
      if (storedTheme() === "system") {
        applyTheme("system");
      }
    };
    systemScheme.addEventListener("change", updateSystemTheme);
    // The look and language chosen in another tab apply here too; applying the theme also applies
    // the stored accent color.
    const unwatchTheme = watchStorage([colorSchemeStorageKey, accentColorStorageKey], () => {
      applyTheme(storedTheme());
    });
    const unwatchLocale = watchStorage(localeStorageKey, () => {
      const locale = storedLocale();
      activateLocale(locale);
      layoutI18n.activate(locale);
      document.documentElement.lang = locale;
    });
    return () => {
      systemScheme.removeEventListener("change", updateSystemTheme);
      unwatchTheme();
      unwatchLocale();
    };
  });

  onNavigate((navigation) => {
    if (!browser || !document.startViewTransition || isPlaybackViewTransitionRunning()) {
      return;
    }

    const sourcePath = client.route(navigation.from?.url.pathname);
    const destinationPath = client.route(navigation.to?.url.pathname);
    const collectionTarget = collectionHistoryTransitionTarget(sourcePath, destinationPath);

    // A normal grid click opts in at the exact clicked card. History navigation
    // has no click event, so recover the same target from its two route entries.
    if (
      collectionTarget &&
      (navigation.type === "popstate" || detailCollectionTarget(sourcePath) === collectionTarget)
    ) {
      app.collectionViewTransitionTarget = collectionTarget;
    }

    return new Promise<void>((resolve) => {
      try {
        const transition = document.startViewTransition(async () => {
          resolve();
          await navigation.complete;
        });
        void transition.finished.then(
          () => (app.collectionViewTransitionTarget = null),
          () => (app.collectionViewTransitionTarget = null),
        );
      } catch {
        app.collectionViewTransitionTarget = null;
        resolve();
      }
    });
  });

  $effect(() => {
    if (browser && data) {
      app.seedSession(data.session, data.profiles);
    }
    const locale = app.user?.locale ?? data?.session?.user.locale ?? storedLocale();
    layoutI18n.activate(localeFrom(locale));
    applyLocale(locale);
    applyTheme(storedTheme());
  });
</script>

<div
  {...style("min-h-svh font-sans text-sm text-ink antialiased bg-canvas")}
  data-playback-view-transition-target={app.player.ui.viewTransitionTarget}
  data-collection-view-transition-target={app.collectionViewTransitionTarget}
>
  {@render children()}
  <Tooltips />
  <DevDock />
</div>
