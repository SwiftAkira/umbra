import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The app's version, from package.json (bumped with every release)
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// Tauri sets TAURI_DEV_HOST when running on a phone/emulator so the device can reach the dev server
const host = process.env.TAURI_DEV_HOST;

// `pnpm demo` (apps/api/scripts/demo.ts): the account API and the test checkout are served
// through this dev server, so the demo works from one address (also behind a preview proxy)
const demo = process.env.UMBRA_DEMO_API_PORT
  ? {
      api: Number(process.env.UMBRA_DEMO_API_PORT),
      pay: Number(process.env.UMBRA_DEMO_PAY_PORT),
      app: Number(process.env.UMBRA_DEMO_APP_PORT) || 1420,
      expose: process.env.UMBRA_DEMO_EXPOSE === "1",
    }
  : null;
const strip = (prefix: string) => (path: string) => path.slice(prefix.length) || "/";

export default defineConfig({
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  clearScreen: false,
  server: {
    port: demo?.app ?? 1420,
    strictPort: true,
    // The demo listens on 127.0.0.1 itself: "localhost" can mean only ::1 (IPv6), e.g. on CI runners
    host: host || (demo ? (demo.expose ? "0.0.0.0" : "127.0.0.1") : false),
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
    ...(demo && {
      allowedHosts: demo.expose ? true : undefined,
      proxy: {
        "/demo/api": { target: `http://127.0.0.1:${demo.api}`, rewrite: strip("/demo/api") },
        "/demo/pay": { target: `http://127.0.0.1:${demo.pay}`, rewrite: strip("/demo/pay"), headers: { "x-umbra-demo": "1" } },
      },
    }),
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
