import { resolve } from "node:path";
import { defineConfig } from "vite";

// GitHub Pages serves the site from /umbra/; locally it lives at /
export default defineConfig({
  base: process.env.BASE ?? "/",
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: {
        home: resolve(import.meta.dirname, "index.html"),
        setup: resolve(import.meta.dirname, "setup/index.html"),
        checkout: resolve(import.meta.dirname, "checkout/index.html"),
        link: resolve(import.meta.dirname, "link/index.html"),
      },
    },
  },
});
