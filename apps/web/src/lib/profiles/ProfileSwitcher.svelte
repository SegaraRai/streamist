<script lang="ts">
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { useApp } from "#lib/state.svelte.ts";
  import Avatar from "#lib/ui/Avatar.svelte";
  import { menuPopover } from "#lib/ui/popover.ts";

  import { profileAvatarId } from "./avatar.ts";

  const app = useApp();
  const client = app.client;

  let {
    onNavigate = () => {},
  }: {
    onNavigate?: () => void;
  } = $props();

  const active = $derived(app.activeProfile);

  const menuId = "profile-switcher-menu";
  const trigger = style.ref("trigger");
  const switcher = style.ref("switcher");

  async function select(profileId: string) {
    onNavigate();
    await app.switchProfile(profileId);
  }
</script>

{#if active}
  <div {...style(switcher, style.anchorScope([trigger]), "mt-4 pt-3 border-line border-t")}>
    <button
      {...style(
        trigger,
        trigger.asAnchor(),
        "flex w-full px-2 py-2 items-center gap-2.5 text-left rounded-xl actionable:ah:bg-raised",
        // Keep the trigger highlighted while the profile switcher popover is open.
        { [switcher("has-[>[popover]:popover-open]")]: "bg-raised" },
      )}
      type="button"
      aria-label={$t`Switch profile`}
      popovertarget={menuId}
    >
      <Avatar {...style("size-8 flex-none")} id={profileAvatarId(active, app.user?.id)} />
      <span {...style("flex min-w-0 flex-1 flex-col gap-0.5")}>
        <strong {...style("truncate")}>{active.name}</strong>
        <span {...style("truncate text-xs text-muted")}>
          {active.kind === "owner" ? $t`Owner profile` : $t`Managed profile`}
        </span>
      </span>
      <span {...style("icon-lucide--chevrons-up-down flex-none text-muted")}></span>
    </button>
    <div
      {@attach menuPopover}
      {...style(
        trigger.positionAnchor(),
        "fixed inset-auto z-80 grid my-2 w-[anchor-size(width)] p-1.5 gap-1 bg-raised rounded-xl border border-line shadow-2xl",
        "[position-area:block-start_span-inline-end] [position-try-fallbacks:flip-block,flip-inline] not-[:popover-open]:hidden backdrop:bg-transparent",
      )}
      id={menuId}
      popover="auto"
    >
      {#each app.profiles as profile}
        <button
          {...style(
            "flex px-2.5 py-2 items-center gap-2 text-left rounded-lg actionable:ah:bg-canvas",
          )}
          type="button"
          aria-pressed={active.id === profile.id}
          onclick={() => {
            void select(profile.id);
          }}
        >
          <Avatar {...style("size-6 flex-none")} id={profileAvatarId(profile, app.user?.id)} />
          <span {...style("truncate min-w-0 flex-1")}>
            {profile.name}
          </span>
          {#if active.id === profile.id}
            <span {...style("icon-lucide--check flex-none text-accent-text")}></span>
          {/if}
        </button>
      {/each}
      {#if app.ownerProfile?.id === active.id}
        <a
          {...style("flex px-2.5 py-2 items-center gap-2 rounded-lg actionable:ah:bg-canvas")}
          href={client.href("/profiles")}
          onclick={onNavigate}
        >
          <span {...style("icon-lucide--users-round flex-none")}></span>
          <span {...style("truncate min-w-0")}>
            {$t`Manage profiles`}
          </span>
        </a>
      {/if}
    </div>
  </div>
{/if}
