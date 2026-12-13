import {
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";

import { requestJson } from "./api";
import type { ClientContext } from "./client-context.svelte";

interface OptionsResponse<T> {
  challengeId: string;
  options: T;
}

export async function loginWithPasskey(client: ClientContext, username: string): Promise<void> {
  const challenge = (await requestJson(client, "/auth/login/options", {
    method: "POST",
    body: JSON.stringify({ username }),
  })) as OptionsResponse<PublicKeyCredentialRequestOptionsJSON>;
  const response = await startAuthentication({ optionsJSON: challenge.options });
  await requestJson(client, "/auth/login/verify", {
    method: "POST",
    body: JSON.stringify({ challengeId: challenge.challengeId, response }),
  });
}

/** What a registration link allows: a fixed username, and whether it creates the owner. */
export interface RegistrationLink {
  username: string | null;
  owner: boolean;
}

export async function lookupRegistrationLink(
  client: ClientContext,
  code: string,
): Promise<RegistrationLink> {
  return (await requestJson(client, "/auth/register/invitation", {
    method: "POST",
    body: JSON.stringify({ code }),
  })) as RegistrationLink;
}

export async function registerPasskey(
  client: ClientContext,
  input: {
    username: string;
    code: string;
  },
): Promise<void> {
  const challenge = (await requestJson(client, "/auth/register/options", {
    method: "POST",
    body: JSON.stringify(input),
  })) as OptionsResponse<PublicKeyCredentialCreationOptionsJSON>;
  const response = await startRegistration({ optionsJSON: challenge.options });
  await requestJson(client, "/auth/register/verify", {
    method: "POST",
    body: JSON.stringify({ challengeId: challenge.challengeId, response }),
  });
}

export async function addPasskey(client: ClientContext): Promise<void> {
  const challenge = (await requestJson(client, "/auth/passkeys/options", {
    method: "POST",
  })) as OptionsResponse<PublicKeyCredentialCreationOptionsJSON>;
  const response = await startRegistration({ optionsJSON: challenge.options });
  await requestJson(client, "/auth/passkeys/verify", {
    method: "POST",
    body: JSON.stringify({ challengeId: challenge.challengeId, response }),
  });
}
