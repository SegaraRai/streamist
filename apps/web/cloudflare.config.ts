import { COMPATIBILITY_DATE, instance, resourceNames } from "@streamist/deploy/instance";
import { bindings, defineConfig } from "cf/config";

export default defineConfig(() => {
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
          "/instance*",
          "/oauth/consent*",
          "/oauth/native/*",
          "/.well-known/streamist-release",
          // Browsers call remote functions here on client-side navigation.
          "/_app/remote/*",
        ],
        htmlHandling: "auto-trailing-slash",
        notFoundHandling: "404-page",
      },
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
          headSamplingRate: 0.1,
        },
      },
      env: {
        // Bound by name so the web app does not depend on the API source.
        API: bindings.worker({ worker: names.api }),
        API_ORIGIN: bindings.text(deployed ? `https://${site.hostname}` : "http://localhost:8787"),
        WEB_RELEASE_ID: bindings.text(process.env.STREAMIST_WEB_RELEASE_ID?.trim() || "local"),
      },
    },
  };
});
