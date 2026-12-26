import { browser } from "$app/env";
import {
  createApiTransport,
  scopedHref,
  scopedStorageKey,
  type ApiTransport,
  type ClientScope,
} from "@streamist/client/api-transport";
import type { RetryReason } from "@streamist/core/request-retry";
import { getContext, setContext } from "svelte";

import { scopeFromPath } from "#platform/scope";

/** A native page outside any account, such as the sign-in page. */
const SIGNED_OUT_SCOPE: ClientScope = {
  account: "signed-out",
  profile: null,
  prefix: "",
};

const ACTIVE_PROFILE_KEY = "streamist:active-profile";

/**
 * Everything a page needs to talk to its account: the scope its URL names, the API transport and
 * storage keys of that scope, and the profile the page views. The root layout creates one per
 * document and passes it down; modules receive it as an argument instead of reading a current
 * account.
 */
export class ClientContext {
  readonly scope: ClientScope;
  readonly api: ApiTransport;
  /** The profile requests are made for. Native pages take it from the URL and never change it. */
  profile = $state<string | null>(null);
  /**
   * Requests waiting to be sent again because the API rate-limited them or is being updated,
   * which the shell tells the user about.
   */
  waitingRequests = $state<Record<RetryReason, number>>({
    rate_limited: 0,
    unavailable: 0,
  });

  constructor(scope: ClientScope) {
    this.scope = scope;
    this.profile =
      scope.profile !== undefined
        ? scope.profile
        : browser
          ? localStorage.getItem(this.key(ACTIVE_PROFILE_KEY))
          : null;
    this.api = createApiTransport(
      scope,
      () => this.profile,
      ({ reason }, waiting) => {
        this.waitingRequests[reason] = Math.max(
          0,
          this.waitingRequests[reason] + (waiting ? 1 : -1),
        );
      },
    );
  }

  /** Whether the page chooses its profile (browser) rather than its URL naming it (native). */
  get choosesProfile(): boolean {
    return this.scope.profile === undefined;
  }

  /** A storage key of this account. */
  key(name: string): string {
    return scopedStorageKey(this.scope, name);
  }

  /** A storage id of this account's user as the current profile. */
  profileKey(userId: string): string {
    return `${this.key(userId)}:${this.profile ?? "owner"}`;
  }

  /** The application path of a page `pathname` of this scope, for comparing routes. */
  route(pathname: string): string;
  route(pathname: string | undefined): string | undefined;
  route(pathname: string | undefined): string | undefined {
    const prefix = this.scope.prefix;
    if (pathname === undefined || !prefix || !pathname.startsWith(prefix)) {
      return pathname;
    }
    return pathname.slice(prefix.length) || "/";
  }

  /** An application path of this scope. */
  href(path: string): string {
    return scopedHref(this.scope, path);
  }

  /** Records the profile a browser page chose. Native pages navigate to another scope instead. */
  chooseProfile(profileId: string | null): void {
    if (!this.choosesProfile) {
      return;
    }
    this.profile = profileId;
    if (browser) {
      if (profileId) {
        localStorage.setItem(this.key(ACTIVE_PROFILE_KEY), profileId);
      } else {
        localStorage.removeItem(this.key(ACTIVE_PROFILE_KEY));
      }
    }
  }
}

export function clientContextFor(url: Pick<URL, "pathname">): ClientContext {
  return new ClientContext(scopeFromPath(url.pathname) ?? SIGNED_OUT_SCOPE);
}

const CLIENT_CONTEXT = Symbol("streamist:client");

export function setClientContext(client: ClientContext): ClientContext {
  return setContext(CLIENT_CONTEXT, client);
}

export function useClient(): ClientContext {
  const client = getContext<ClientContext | undefined>(CLIENT_CONTEXT);
  if (!client) {
    throw new Error("useClient() must be called inside the root layout");
  }
  return client;
}
