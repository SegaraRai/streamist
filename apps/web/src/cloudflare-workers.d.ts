declare module "cloudflare:workers" {
  /** The Web Worker's bindings, declared in cloudflare.config.ts. */
  export const env: {
    API?: {
      fetch(request: Request): Promise<Response>;
    };
    API_ORIGIN?: string;
    WEB_RELEASE_ID?: string;
  };
}
