<script lang="ts">
  import { Trans, msg, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import { Task } from "#lib/loading/task.svelte.ts";
  import PermissionChoices from "#lib/oauth/PermissionChoices.svelte";
  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  import type { AccountGrant } from "./settings.ts";

  let {
    onsave,
  }: {
    /** Called with the selected optional scopes to persist for `grant`. */
    onsave: (grant: AccountGrant, scopes: string[]) => Promise<void>;
  } = $props();

  let element = $state<HTMLDialogElement>();
  let grant = $state.raw<AccountGrant>();
  let chosen = $state<string[]>([]);

  const saving = new Task();

  const optional = $derived(grant?.optionalScopes ?? []);
  const required = $derived(grant?.scopes.filter((scope) => !optional.includes(scope)) ?? []);

  export function open(next: AccountGrant) {
    grant = next;
    chosen = next.scopes.filter((scope) => next.optionalScopes?.includes(scope));
    saving.error = null;
    element?.showModal();
  }

  async function save() {
    const edited = grant;
    if (!edited) {
      return;
    }
    const saved = await saving.run(
      () => onsave(edited, chosen),
      msg`Could not change the permissions.`,
    );
    if (saved) {
      element?.close();
    }
  }
</script>

<ModalDialog bind:element labelledby="grant-permissions-title" dismissible={false}>
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <ModalHeader id="grant-permissions-title">
      {$t`Change permissions`}
    </ModalHeader>
    {#if grant}
      <p {...style("text-sm text-muted leading-relaxed")}>
        <Trans>
          Choose what “<strong>{grant.name ?? grant.client.name}</strong>” can do. Changes apply at
          once.
        </Trans>
        {#if grant.client.platform === "MCP"}
          {$t`Some agents show new tools only after you connect them again.`}
        {/if}
      </p>
      <PermissionChoices {required} {optional} disabled={saving.running} bind:chosen />
    {/if}
    {#if saving.error}
      <p role="alert" {...style("text-sm text-danger")}>
        {typeof saving.error === "string" ? saving.error : $t(saving.error)}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <button
        {...style("button-secondary")}
        type="button"
        disabled={saving.running}
        onclick={() => {
          element?.close();
        }}
      >
        {$t`Cancel`}
      </button>
      <button
        {...style("button-primary")}
        type="submit"
        disabled={saving.running}
        aria-busy={saving.running}
      >
        {$t`Save`}
      </button>
    </div>
  </form>
</ModalDialog>
