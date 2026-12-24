import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { publicLinks } from "./src/public-links.ts";

/**
 * A Content-Security-Policy for pages that hold something worth stealing, as a <meta> tag
 * (GitHub Pages can't send headers) and only in the built site (Vite's dev server needs inline
 * scripts and styles).
 *
 * The "add this device" page shows a code that signs a device in to someone's plan: it may only
 * load this site's own files, and can't send anything anywhere.
 *
 * Not the checkout page yet: Paddle.js loads its own scripts, styles and frames, so its policy
 * has to be tried against Paddle's sandbox first.
 */
const CSP: Record<string, string> = {
  "/link/index.html":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'",
};

// See src/public-links.ts: with the source private, the pages' GitHub links lead to the public repository
function publicRepository(): Plugin {
  return { name: "umbra-public-repo", transformIndexHtml: (html) => publicLinks(html, process.env.UMBRA_PUBLIC_REPO) };
}

function contentSecurityPolicy(): Plugin {
  return {
    name: "umbra-csp",
    apply: "build",
    transformIndexHtml(_html, ctx) {
      const policy = CSP[ctx.path];
      return policy ? [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: policy }, injectTo: "head-prepend" }] : [];
    },
  };
}

// GitHub Pages serves the site from /umbra/; locally it lives at /
export default defineConfig({
  base: process.env.BASE ?? "/",
  plugins: [publicRepository(), contentSecurityPolicy()],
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
