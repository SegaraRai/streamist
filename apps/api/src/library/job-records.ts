import { TransformCommandSchema, type TransformCommand } from "@streamist/core/ingest";

/** A command as its row holds it, with who runs its job. */
interface CommandRow {
  command: string;
  executor: string;
}

/** What a stored command says, before the schema has checked it. */
export const commandValue = ({ command, executor }: CommandRow): object => ({
  ...(JSON.parse(command) as object),
  executor,
});

export const storedCommand = (row: CommandRow): TransformCommand =>
  TransformCommandSchema.parse(commandValue(row));

/** A command to store. Who runs it is left to its job, which can be handed to the server. */
export function commandJson({ executor: _executor, ...command }: TransformCommand): string {
  return JSON.stringify(command);
}
