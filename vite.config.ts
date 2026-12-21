import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The web app. While developing, API calls go to the server on port 3000. */
export default defineConfig({
  root: "web",
  plugins: [react()],
  // Fonts stay separate files, so the content security policy can forbid data: fonts.
  build: { outDir: "../dist/web", emptyOutDir: true, assetsInlineLimit: 0 },
  server: { proxy: { "/api": { target: "http://localhost:3000", ws: true } } },
});
