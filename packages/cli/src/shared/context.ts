import { selectProfile, type Profile } from "@streamist/core/library";

import { accountName, type Account } from "../auth/accounts.ts";
import { connect, type Api } from "../auth/session.ts";
import { StreamistClient } from "./client.ts";
import { Output } from "./output.ts";

export type GlobalOptions = {
  account?: string;
  json?: boolean;
  profile?: string;
};

/** The profile a command was asked to act as, and where it was asked. */
export type ProfileSelection = {
  selector: string;
  source: "option" | "environment" | "saved";
};

/** Per-invocation state shared by every command: output mode and a lazily signed-in client. */
export class Context {
  readonly out: Output;
  readonly account: string | undefined;

  readonly #asked: ProfileSelection | null;
  #connection: Promise<{ api: Api; account: Account | null }> | undefined;
  #client: Promise<StreamistClient> | undefined;

  constructor(options: GlobalOptions, env: NodeJS.ProcessEnv = process.env) {
    this.out = new Output(options.json ?? false);
    this.account = options.account === undefined ? undefined : accountName.parse(options.account);
    this.#asked =
      options.profile !== undefined
        ? { selector: options.profile, source: "option" }
        : env.STREAMIST_PROFILE
          ? { selector: env.STREAMIST_PROFILE, source: "environment" }
          : null;
  }

  #connect() {
    this.#connection ??= connect(this.account);
    return this.#connection;
  }

  /** The profile asked for: `--profile`, else STREAMIST_PROFILE, else the account's saved one. */
  async profileSelection(): Promise<ProfileSelection | null> {
    if (this.#asked) {
      return this.#asked;
    }
    const { account } = await this.#connect();
    return account?.profile ? { selector: account.profile, source: "saved" } : null;
  }

  /** The saved account in use, or null when STREAMIST_ORIGIN signs in without one. */
  async savedAccount(): Promise<Account | null> {
    return (await this.#connect()).account;
  }

  /** A client that acts as the owner, whatever profile was asked for. */
  async ownerClient(): Promise<StreamistClient> {
    return new StreamistClient((await this.#connect()).api);
  }

  /** The profile that commands act as, or null for the owner's when none was asked for. */
  async profile(): Promise<Profile | null> {
    const selection = await this.profileSelection();
    if (!selection) {
      return null;
    }
    const profiles = await (await this.ownerClient()).profiles();
    const selected = selectProfile(profiles, selection.selector);
    if ("error" in selected) {
      throw new Error(
        selected.error === "ambiguous"
          ? `Several profiles are named ${selection.selector}; give the ID from streamist profile list.`
          : selection.source === "saved"
            ? "The account's saved profile no longer exists. Run streamist profile use owner."
            : `No profile ${selection.selector}. Run streamist profile list.`,
      );
    }
    return selected.profile;
  }

  /** The client of the profile asked for, or of the owner. */
  client(): Promise<StreamistClient> {
    this.#client ??= (async () => {
      const { api } = await this.#connect();
      const profile = await this.profile();
      return new StreamistClient(profile ? api.asProfile(profile.id) : api);
    })();
    return this.#client;
  }
}

/** Builds the Context from the root program's global options. */
export function contextOf(command: { optsWithGlobals(): object }): Context {
  return new Context(command.optsWithGlobals());
}
