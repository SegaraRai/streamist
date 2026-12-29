import {
  COMPATIBILITY_DATE,
  WORKER_OBSERVABILITY,
  instance,
  resourceNames,
} from "@streamist/deploy/instance";
import { bindings, defineConfig } from "cf/config";

export default defineConfig(({ mode }) => {
  const site = instance();
  const names = resourceNames(site.prefix);
  const deployed = site.hostname !== undefined;
  return {
    worker: {
      name: names.web,
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
      domains: site.hostname ? [site.hostname] : [],
      workersDev: !deployed,
      assets: {
        // Dynamic SvelteKit routes must not pass through the assets-first negative cache while a
        // new asset manifest propagates. Hashed assets and other files stay on Static Assets.
        runWorkerFirst: [
          "/",
          "/login*",
          "/register*",
          "/offline*",
          "/now-playing*",
          "/albums*",
          "/artists*",
          "/playlists*",
          "/tracks*",
          "/upload*",
          "/search*",
          "/profiles*",
          "/settings*",
          "/trash*",
          "/history*",
          "/instance*",
          "/oauth/code*",
          "/oauth/consent*",
          "/oauth/done*",
          "/oauth/error*",
          "/.well-known/streamist-release",
          // Browsers call remote functions here on client-side navigation.
          "/_app/remote/*",
        ],
        htmlHandling: "auto-trailing-slash",
        // A missing file goes to the Worker, whose adapter answers `no-store`. Static Assets would send
        // the 404 with the `immutable` header of the path, and an edge or browser that asked for a
        // new chunk before the deployment reached it would keep the 404 for a year.
        notFoundHandling: "none",
      },
      observability: WORKER_OBSERVABILITY,
      env: {
        // Bound by name so the web app does not depend on the API source. In development it uses
        // API_ORIGIN instead: a binding would need a registry that both servers are told to share,
        // and would fail for a while after the API's server was killed.
        ...(mode !== "development" && { API: bindings.worker({ worker: names.api }) }),
        API_ORIGIN: bindings.text(deployed ? `https://${site.hostname}` : "http://localhost:8716"),
        WEB_RELEASE_ID: bindings.text(process.env.STREAMIST_WEB_RELEASE_ID?.trim() || "local"),
      },
    },
  };
});
