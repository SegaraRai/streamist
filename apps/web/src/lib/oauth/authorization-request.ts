import { z } from "zod";

/** OAuth authorization request payload returned by `GET /oauth/request/:token`. */
export const AuthorizationRequestSchema = z.object({
  client: z.object({
    id: z.string(),
    name: z.string(),
    platform: z.string(),
    /**
     * Hostname from which Streamist fetched a third-party MCP client's metadata.
     * The display name itself is self-asserted by the client.
     */
    host: z.string().nullable(),
  }),
  /** Redirect destination for the authorization code; `local` is true for loopback/local receivers. */
  redirect: z.object({
    host: z.string(),
    local: z.boolean(),
  }),
  /** Optional device name reported by the client, used as the initial input value. */
  deviceName: z.string().nullable(),
  scope: z.string(),
  /** Scopes required by the client and always granted on acceptance. */
  required: z.array(z.string()),
  /** Optional scopes the user may toggle, and the subset checked by default. */
  optional: z.array(z.string()),
  suggested: z.array(z.string()),
});

export type AuthorizationRequest = z.infer<typeof AuthorizationRequestSchema>;
