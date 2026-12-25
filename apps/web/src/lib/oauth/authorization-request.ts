import { z } from "zod";

/** What an app asks for, as `GET /oauth/request/:token` answers it to the signed-in account. */
export const AuthorizationRequestSchema = z.object({
  client: z.object({
    id: z.string(),
    name: z.string(),
    platform: z.string(),
    /**
     * The host of the URL a third-party MCP client named itself by. Streamist fetched its
     * metadata from there; the name is only what the client says about itself.
     */
    host: z.string().nullable(),
  }),
  /** Where the code goes; `local` when only a program on this computer receives it. */
  redirect: z.object({
    host: z.string(),
    local: z.boolean(),
  }),
  /** What the app calls the device it runs on, if it said so: a name to start from. */
  deviceName: z.string().nullable(),
  scope: z.string(),
  /** Granted with any acceptance: what the app cannot work without. */
  required: z.array(z.string()),
  /** What the account holder chooses whether to grant, and which start checked. */
  optional: z.array(z.string()),
  suggested: z.array(z.string()),
});

export type AuthorizationRequest = z.infer<typeof AuthorizationRequestSchema>;
