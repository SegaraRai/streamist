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

import { sendRequest } from "#platform/request";
import { scopeFromPath } from "#platform/scope";

/** Scope used for native pages outside any signed-in account (e.g. the sign-in screen). */
const SIGNED_OUT_SCOPE: ClientScope = {
  account: "signed-out",
  profile: null,
  prefix: "",
};

const ACTIVE_PROFILE_KEY = "streamist:active-profile";

/**
 * Per-document context for communicating with a single account: its URL scope, API transport,
 * scoped storage keys, and active profile. Created by the root layout and passed down via
 * context; modules accept it explicitly rather than reading global account state.
 */
export class ClientContext {
  readonly scope: ClientScope;
  readonly api: ApiTransport;
  /** Active profile ID for API requests. Native pages derive this from the URL and keep it fixed. */
  profile = $state<string | null>(null);
  /**
   * Count of in-flight requests awaiting retry due to API rate limiting or temporary unavailability,
   * displayed in the app shell.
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
      sendRequest,
    );
  }

  /** Whether the client selects its profile in-page (web) rather than via the URL path (native). */
  get choosesProfile(): boolean {
    return this.scope.profile === undefined;
  }

  /** Returns a storage key scoped to this account. */
  key(name: string): string {
    return scopedStorageKey(this.scope, name);
  }

  /** Returns a storage identifier scoped to this account, user, and active profile. */
  profileKey(userId: string): string {
    return `${this.key(userId)}:${this.profile ?? "owner"}`;
  }

  /** Strips this scope's URL prefix from `pathname` to produce a comparable application route. */
  route(pathname: string): string;
  route(pathname: string | undefined): string | undefined;
  route(pathname: string | undefined): string | undefined {
    const prefix = this.scope.prefix;
    if (pathname === undefined || !prefix || !pathname.startsWith(prefix)) {
      return pathname;
    }
    return pathname.slice(prefix.length) || "/";
  }

  /** Prefixes an application path with this scope's URL prefix. */
  href(path: string): string {
    return scopedHref(this.scope, path);
  }

  /** Persists the selected profile in browser mode; native pages navigate to another scope instead. */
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
