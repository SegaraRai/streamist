<script lang="ts">
  import { browser } from "$app/env";
  import { onNavigate } from "$app/navigation";
  import { page } from "$app/state";
  import { setupI18n } from "@lingui/core";
  import { DEFAULT_LOCALE } from "@streamist/core/locale";
  import { setLinguiContext } from "lingui-for-svelte";
  import { style } from "stillwind/svelte";
  import { onMount, untrack } from "svelte";

  import DevDock from "#fixtures/DevDock.svelte";
  import { clientContextFor, setClientContext } from "#lib/client-context.svelte.ts";
  import {
    activateLocale,
    applyLocale,
    catalogs,
    deviceLocale,
    localeFrom,
    localeStorageKey,
    showLocale,
    storedLocale,
  } from "#lib/i18n.ts";
  import { getPageLocale } from "#lib/i18n/locale.remote.ts";
  import { isBeforeSignIn, isForAccount } from "#lib/i18n/locale.ts";
  import { getAppData } from "#lib/library/app-data.remote.ts";
  import {
    collectionHistoryTransitionTarget,
    detailCollectionTarget,
  } from "#lib/library/collection-view-transition.ts";
  import { isPlaybackViewTransitionRunning } from "#lib/playback/playback-view-transition.ts";
  import { AppState, setAppState } from "#lib/state.svelte.ts";
  import { watchStorage } from "#lib/storage-sync.ts";
  import { applyTheme } from "#lib/theme/theme.ts";
  import Tooltips from "#lib/ui/Tooltips.svelte";
  import { endHydration } from "#lib/ui/virtual/first-draw.ts";
  import { installPlatform } from "#platform/client";
  import ContextMenu from "#platform/ContextMenu.svelte";
  import TitleBar from "#platform/TitleBar.svelte";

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
    locale: DEFAULT_LOCALE,
    messages: catalogs,
  });
  setLinguiContext(layoutI18n);

  // Only signed-in pages share the app data query; public and error pages have no session.
  const data = $derived(page.route.id?.startsWith("/(app)") ? await getAppData() : null);
  // Other pages render in the language of the account or the request, on the server too.
  const forAccount = $derived(isForAccount(page.route.id));
  const requested = $derived(data ? null : await getPageLocale(forAccount));

  layoutI18n.activate(untrack(() => localeFrom(data?.session?.user.locale ?? requested)));

  onMount(() => {
    endHydration();
    app.device.start();
    const systemScheme = matchMedia("(prefers-color-scheme: light)");
    const updateSystemTheme = () => {
      if (app.device.values.theme === "system") {
        applyTheme("system", app.device.values.accentColor);
      }
    };
    systemScheme.addEventListener("change", updateSystemTheme);
    // The language chosen in another tab applies here too.
    const unwatchLocale = watchStorage(localeStorageKey, () => {
      const locale = storedLocale();
      activateLocale(locale);
      layoutI18n.activate(locale);
      document.documentElement.lang = locale;
    });
    return () => {
      systemScheme.removeEventListener("change", updateSystemTheme);
      unwatchLocale();
    };
  });

  onNavigate((navigation) => {
    // A shallow one keeps the page: Now Playing opens over it, or only its address changes.
    if (
      !browser ||
      navigation.shallow ||
      !document.startViewTransition ||
      isPlaybackViewTransitionRunning()
    ) {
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
          () => {
            app.collectionViewTransitionTarget = null;
          },
          () => {
            app.collectionViewTransitionTarget = null;
          },
        );
      } catch {
        app.collectionViewTransitionTarget = null;
        resolve();
      }
    });
  });

  $effect(() => {
    const account = app.user?.locale ?? data?.session?.user.locale;
    // Pages before the sign-in speak the device's language, whoever used it last.
    const locale =
      account ??
      (forAccount ? requested : null) ??
      (isBeforeSignIn(page.route.id) ? deviceLocale() : storedLocale());
    layoutI18n.activate(localeFrom(locale));
    if (account) {
      applyLocale(account);
    } else {
      showLocale(locale);
    }
  });

  // After `onMount` above has read what this device stores: the page shows it already, and the
  // server's idea of it must not replace it.
  $effect(() => {
    applyTheme(app.device.values.theme, app.device.values.accentColor);
  });
</script>

<div
  {...style("min-h-svh font-sans text-sm text-ink antialiased bg-canvas")}
  data-playback-view-transition-target={app.player.ui.viewTransitionTarget}
  data-collection-view-transition-target={app.collectionViewTransitionTarget}
>
  <TitleBar />
  {@render children()}
  <Tooltips />
  <ContextMenu />
  <DevDock />
</div>
