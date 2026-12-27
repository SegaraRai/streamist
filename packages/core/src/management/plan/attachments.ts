import { mergeDefined, type CommandOf, type PlanDraft } from "./draft.ts";

export function planAttachmentCommand(draft: PlanDraft, command: CommandOf<"attachment">): void {
  const { get, put, remove } = draft;

  switch (command.type) {
    case "attachment.update": {
      put(mergeDefined(get("attachment", command.attachmentId), command.patch));
      break;
    }
    case "attachment.move": {
      const attachment = get("attachment", command.attachmentId);
      put({
        ...attachment,
        albumId: get("album", command.albumId).id,
      });
      break;
    }
    case "attachment.delete": {
      remove(get("attachment", command.attachmentId));
      break;
    }
  }
}
