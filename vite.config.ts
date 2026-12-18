/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

// Paths compared with forward slashes and in lower case (Windows paths ignore case).
const normalize = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const projectRoot = normalize(
  decodeURIComponent(new URL(".", import.meta.url).pathname).replace(/^[/](?=[a-zA-Z]:)/, "")
);
// The only files and folders the dev server reloads on.
const WATCHED = [
  "src",
  "packages",
  "public",
  "index.html",
  "package.json",
  "tsconfig.json",
  "tsconfig.node.json",
  "vite.config.ts",
];

const nodeStorageOff: string[] =
  process.allowedNodeEnvironmentFlags.has("--experimental-webstorage") ? ["--no-experimental-webstorage"] : [];

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],

  // App version shown in the UI, taken from package.json.
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version || "dev"),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. watch only the frontend. Anything else in the project folder (Cargo's
      //    `target/`, a half-finished browser download, test folders) can be
      //    locked by Windows, and a locked file crashes the watcher (EBUSY).
      ignored: (file: string) => {
        const f = normalize(file);
        if (f.indexOf(`${projectRoot}/`) !== 0) return false;
        const rel = f.slice(projectRoot.length + 1);
        return !WATCHED.some((name) => rel === name || rel.indexOf(`${name}/`) === 0);
      },
    },
  },

  // Unit tests (vitest). Node 25 and newer have their own localStorage, which
  // hides the test window's and fails without a storage file: turn it off.
  test: {
    // packages/plugin-starter has its own tests (node --test).
    include: ["src/**/*.test.{ts,tsx}"],
    poolOptions: {
      forks: { execArgv: nodeStorageOff },
      threads: { execArgv: nodeStorageOff },
    },
  },
}));
