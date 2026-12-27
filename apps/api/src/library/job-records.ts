import { TransformCommandSchema, type TransformCommand } from "@streamist/core/ingest";

/** Raw stored transform command row paired with its job's executor. */
interface CommandRow {
  command: string;
  executor: string;
}

/** Parses stored command JSON and merges the job-level executor before schema validation. */
export const commandValue = ({ command, executor }: CommandRow): object => ({
  ...(JSON.parse(command) as object),
  executor,
});

export const storedCommand = (row: CommandRow): TransformCommand =>
  TransformCommandSchema.parse(commandValue(row));

/** Serializes a transform command for storage, omitting `executor` (stored on the parent job row). */
export function commandJson({ executor: _executor, ...command }: TransformCommand): string {
  return JSON.stringify(command);
}
