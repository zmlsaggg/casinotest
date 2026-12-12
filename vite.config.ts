import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // Preview sandboxes serve the app from a proxied host, so allow any host.
  server: { host: "0.0.0.0", allowedHosts: true },
  preview: { host: "0.0.0.0", allowedHosts: true },
  define: { __APP_BUILD_ID__: JSON.stringify(process.env.VITE_APP_BUILD_ID ?? "local") },
  build: { target: "es2022", chunkSizeWarningLimit: 900 }
});
