import { defineConfig } from "vite";

// GitHub Pages serves the site from /umbra/; locally it lives at /
export default defineConfig({
  base: process.env.BASE ?? "/",
  build: { target: "es2022", assetsInlineLimit: 0 },
});
