import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Writes /sw.js after the build: service-worker.js with the list of files of this build filled in.
 * The version is a fingerprint of those files, so every changed build gives a new service worker,
 * and browsers then fetch the new files in the background.
 */
function serviceWorker(): Plugin {
  let root = ".";
  let outDir = "dist";
  let photoOrigin = "";
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
  return {
    name: "kookboek-service-worker",
    apply: "build",
    configResolved(config) {
      root = config.root;
      outDir = resolve(root, config.build.outDir);
      try {
        photoOrigin = new URL(config.env.VITE_SUPABASE_URL).origin;
      } catch {
        photoOrigin = ""; // not linked to Supabase yet: there are no photos to keep either
      }
    },
    closeBundle() {
      const hash = createHash("sha256");
      const urls: string[] = [];
      for (const file of files(outDir).sort()) {
        const name = relative(outDir, file).split(sep).join("/");
        if (name === "sw.js" || name.endsWith(".map")) continue;
        hash.update(name).update(readFileSync(file));
        urls.push(name === "index.html" ? "/" : `/${name}`);
      }
      const source = readFileSync(resolve(root, "service-worker.js"), "utf8")
        .replace("__VERSION__", hash.digest("hex").slice(0, 12))
        .replace("__PRECACHE__", JSON.stringify(urls))
        .replace("__PHOTO_ORIGIN__", photoOrigin);
      writeFileSync(join(outDir, "sw.js"), source);
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  build: {
    rollupOptions: {
      output: {
        // React and the Supabase client rarely change. In files of their own they stay in the browser's cache
        // when only the app changes, so an update downloads ±20 kB instead of everything.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          if (id.includes("node_modules/@supabase/")) return "supabase";
        },
      },
    },
  },
});
