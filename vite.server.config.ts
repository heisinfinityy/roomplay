import { defineConfig } from "vite";

/** Packs the server, the check tool and their two libraries, so running them needs only Node.js. */
export default defineConfig({
  build: {
    ssr: true,
    outDir: "dist/server",
    emptyOutDir: true,
    target: "node22",
    minify: false,
    rollupOptions: {
      // Everything stays in one folder: the server finds the web app relative to its own file.
      input: { index: "server/index.ts", check: "server/check.ts" },
      output: { entryFileNames: "[name].js", chunkFileNames: "[name].js" },
    },
  },
  ssr: { noExternal: true },
});
