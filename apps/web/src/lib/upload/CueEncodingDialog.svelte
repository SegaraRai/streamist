<script lang="ts">
  import { parseCueSheet, type CueSheetDecoding, type CueTextEncoding } from "@streamist/core/cue";
  import { Trans, t } from "lingui-for-svelte/macro";
  import { style } from "stillwind/svelte";

  import ModalDialog from "#lib/ui/ModalDialog.svelte";
  import ModalHeader from "#lib/ui/ModalHeader.svelte";

  let {
    element = $bindable(),
    filename,
    decoding,
    onchoose,
  }: {
    element?: HTMLDialogElement | undefined;
    filename: string;
    decoding: CueSheetDecoding;
    /** Invoked with the selected encoding, or null if the dialog is dismissed without submitting. */
    onchoose: (encoding: CueTextEncoding | null) => void;
  } = $props();

  const encodingNames: Record<CueTextEncoding, string> = {
    "utf-8": "UTF-8",
    "utf-16le": "UTF-16LE",
    "utf-16be": "UTF-16BE",
    shift_jis: "Shift_JIS",
    "euc-jp": "EUC-JP",
    gbk: "GBK",
    big5: "Big5",
    "euc-kr": "EUC-KR",
    "windows-1252": "Windows-1252",
  };

  // svelte-ignore state_referenced_locally - parent keys the component by the request
  let encoding = $state<CueTextEncoding>(decoding.encoding);
  let chosen = false;

  // Treat dismissing via Escape or backdrop click as cancellation.
  $effect(() => {
    const dialog = element;
    if (!dialog) {
      return;
    }
    const closed = () => {
      if (!chosen) {
        onchoose(null);
      }
    };
    dialog.addEventListener("close", closed);
    return () => dialog.removeEventListener("close", closed);
  });

  const preview = $derived.by(() => {
    const text = decoding.readings.find((reading) => reading.encoding === encoding)?.text ?? "";
    try {
      const sheet = parseCueSheet(text);
      return {
        title: sheet.title,
        performer: sheet.performer,
        files: sheet.files.map((file) => ({
          filename: file.filename,
          tracks: file.tracks.map((track) => track.title ?? "").filter(Boolean),
        })),
      };
    } catch {
      return null;
    }
  });
</script>

<ModalDialog bind:element labelledby="cue-encoding-title">
  <form
    {...style("modal-form")}
    onsubmit={(event) => {
      event.preventDefault();
      chosen = true;
      onchoose(encoding);
      element?.close();
    }}
    onreset={() => {
      element?.close();
    }}
  >
    <ModalHeader id="cue-encoding-title">
      <Trans>
        Choose the text encoding of <strong>{filename}</strong>
      </Trans>
    </ModalHeader>
    <p {...style("text-muted leading-relaxed")}>
      {$t`The CUE sheet reads differently in several encodings. Choose the one whose titles look right.`}
    </p>
    <label {...style("grid gap-1.5")}>
      {$t`Text encoding`}
      <select {...style("form-control")} bind:value={encoding}>
        {#each decoding.readings as reading (reading.encoding)}
          <option value={reading.encoding}>{encodingNames[reading.encoding]}</option>
        {/each}
      </select>
    </label>
    {#if preview}
      <dl {...style("definition-list")}>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Title`}
          </dt>
          <dd {...style("wrap-break-word")}>
            {preview.title ?? "—"}
          </dd>
        </div>
        <div {...style("definition-row")}>
          <dt {...style("definition-term")}>
            {$t`Artist`}
          </dt>
          <dd {...style("wrap-break-word")}>
            {preview.performer ?? "—"}
          </dd>
        </div>
        {#each preview.files as file, index (index)}
          <div {...style("definition-row")}>
            <dt {...style("definition-term")}>
              {$t`File`}
            </dt>
            <dd {...style("wrap-break-word")}>
              {file.filename}
              {#if file.tracks.length}
                <span {...style("block text-muted")}>
                  {file.tracks.join(" / ")}
                </span>
              {/if}
            </dd>
          </div>
        {/each}
      </dl>
    {:else}
      <p {...style("text-muted")}>
        {$t`This file could not be parsed as a valid CUE sheet with this encoding.`}
      </p>
    {/if}
    <div {...style("modal-actions")}>
      <button {...style("button-secondary")} type="reset">
        {$t`Cancel`}
      </button>
      <button {...style("button-primary")} type="submit" disabled={!preview}>
        {$t`Continue`}
      </button>
    </div>
  </form>
</ModalDialog>
