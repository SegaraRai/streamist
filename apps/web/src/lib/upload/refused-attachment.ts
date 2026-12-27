import { msg } from "@lingui/core/macro";
import { companionFileLimit } from "@streamist/core/ingest";
import { uploadKind } from "@streamist/core/media";

import type { UiMessage } from "#lib/i18n.ts";

/** Validates a candidate album attachment file, returning a localized error message or null if valid. */
export function refusedAttachment(file: File): UiMessage | null {
  if (uploadKind(file) === "audio") {
    return msg`This is music. Import it instead.`;
  }
  if (file.size === 0) {
    return msg`This file is empty`;
  }
  const limit = companionFileLimit({ kind: "supplemental", filename: file.name });
  return limit !== null && file.size > limit
    ? msg`This file is larger than ${String(limit / (1024 * 1024))} MB`
    : null;
}
