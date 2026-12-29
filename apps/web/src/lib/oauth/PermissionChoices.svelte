<script lang="ts">
  import { isScope, withImplied } from "@streamist/core/scopes";
  import { t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { permissions } from "./permissions.ts";

  let {
    required,
    optional,
    chosen = $bindable(),
    name,
    disabled = false,
  }: {
    /** Required scopes always granted on acceptance (displayed as read-only). */
    required: readonly string[];
    optional: readonly string[];
    /** Currently selected optional scopes. */
    chosen: string[];
    /** Returns the form field name for each scope checkbox (used for no-JS form submission). */
    name?: (scope: string) => string;
    disabled?: boolean;
  } = $props();

  /** Toggles a scope while keeping implied scopes checked and unchecking dependent scopes when unchecked. */
  function choose(scope: string, checked: boolean) {
    const current = chosen.filter(isScope);
    const next = new Set<string>(
      checked
        ? withImplied([...current, scope].filter(isScope))
        : current.filter((held) => !withImplied([held]).some((implied) => implied === scope)),
    );
    chosen = optional.filter((candidate) => next.has(candidate));
  }
</script>

{#snippet permissionText(scope: string, badge: string | null)}
  {const permission = $derived(permissions[scope])}
  <span {...style("grid min-w-0 flex-1 gap-x-4 gap-y-0.5 split:grid-cols-[12rem_minmax(0,1fr)]")}>
    <span {...style("flex flex-wrap items-baseline gap-x-2 text-sm font-medium")}>
      {permission ? $t(permission.label) : scope}
      {#if badge}
        <span {...style("font-normal text-xs text-muted")}>
          {badge}
        </span>
      {/if}
    </span>
    {#if permission}
      <span {...style("text-xs/5 text-muted")}>
        {$t(permission.description)}
      </span>
    {/if}
  </span>
{/snippet}

<ul {...style("overflow-hidden rounded-ui-sm border border-line")}>
  {#each required as scope (scope)}
    <li {...style("not-first:border-line not-first:border-t")}>
      <div {...style("flex px-3 py-2 items-start gap-3")}>
        <span {...style("icon-lucide--check mt-0.5 flex-none text-accent-text")}></span>
        {@render permissionText(scope, optional.length > 0 ? $t`Required` : null)}
      </div>
    </li>
  {/each}
  {#each optional as scope (scope)}
    <li {...style("not-first:border-line not-first:border-t")}>
      <label
        {...style(
          "flex px-3 py-2 items-start gap-3 not-has-disabled:cursor-pointer not-has-disabled:hover:bg-current/5",
        )}
      >
        <input
          {...style("mt-0.5 flex-none")}
          type="checkbox"
          name={name?.(scope)}
          value={scope}
          {disabled}
          checked={chosen.includes(scope)}
          onchange={(event) => {
            choose(scope, event.currentTarget.checked);
          }}
        />
        {@render permissionText(scope, null)}
      </label>
    </li>
  {/each}
</ul>
