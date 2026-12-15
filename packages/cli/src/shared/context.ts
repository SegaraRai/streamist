import { accountName } from "../auth/accounts.ts";
import { connect } from "../auth/session.ts";
import { StreamistClient } from "./client.ts";
import { Output } from "./output.ts";

export type GlobalOptions = { account?: string; json?: boolean };

/** Per-invocation state shared by every command: output mode and a lazily signed-in client. */
export class Context {
  readonly out: Output;
  readonly account: string | undefined;
  #client: Promise<StreamistClient> | undefined;

  constructor(options: GlobalOptions) {
    this.out = new Output(options.json ?? false);
    this.account = options.account === undefined ? undefined : accountName.parse(options.account);
  }

  client(): Promise<StreamistClient> {
    this.#client ??= connect(this.account).then(({ api }) => new StreamistClient(api));
    return this.#client;
  }
}

/** Builds the Context from the root program's global options. */
export function contextOf(command: { optsWithGlobals(): object }): Context {
  return new Context(command.optsWithGlobals());
}
