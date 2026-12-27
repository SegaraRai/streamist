import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { CreditRole } from "@streamist/core/library";

export const creditRoleNames: Record<CreditRole, MessageDescriptor> = {
  primary: msg`Primary artist`,
  featured: msg`Featured artist`,
  vocalist: msg`Vocalist`,
  remixer: msg`Remixer`,
  composer: msg`Composer`,
  lyricist: msg`Lyricist`,
  arranger: msg`Arranger`,
  producer: msg`Producer`,
  performer: msg`Performer`,
  conductor: msg`Conductor`,
  other: msg`Other`,
};

/** Formats an artist's role labels on one track, using custom labels when given. */
export function formatCreditRoles(
  credits: readonly { role: CreditRole; roleLabel?: string | null | undefined }[],
  translate: (message: MessageDescriptor) => string,
): string {
  const labels = new Set<string>();
  for (const credit of credits) {
    const label = credit.roleLabel?.trim() || translate(creditRoleNames[credit.role]);
    if (label) {
      labels.add(label);
    }
  }
  return [...labels].join(", ");
}
