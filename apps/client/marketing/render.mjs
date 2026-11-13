/**
 * Renders every ad in marketing/ads.html to PNG, at twice the platform's size so they stay sharp
 * (ad platforms scale them down): marketing/out/<concept>-<format>.png, plus overview.png.
 *
 *   node marketing/shoot.mjs     (fresh screenshots of the app, against `pnpm demo`; optional)
 *   node marketing/render.mjs    [concept…]
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const here = new URL(".", import.meta.url).pathname;
const OUT = `${here}out/`;
mkdirSync(OUT, { recursive: true });

export const CONCEPTS = ["hero", "dark", "calendar", "family", "trip", "promise", "simple", "private"];
const FORMATS = {
  square: { width: 1080, height: 1080 }, // Instagram, Facebook feed
  story: { width: 1080, height: 1920 }, // Stories, Reels, TikTok, WeChat Moments
  landscape: { width: 1200, height: 628 }, // Facebook/X links, Google display
};
const only = process.argv.slice(2);
const concepts = only.length ? only : CONCEPTS;

const browser = await chromium.launch();
for (const [format, size] of Object.entries(FORMATS)) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.error(`${format}: ${e}`));
  for (const c of concepts) {
    await page.goto(`${pathToFileURL(`${here}ads.html`)}?c=${c}&f=${format}`);
    await page.waitForSelector("body[data-ready]");
    await page.locator("#ad").screenshot({ path: `${OUT}${c}-${format}.png` });
    console.log(`✓ ${c}-${format}.png (${size.width * 2}×${size.height * 2})`);
  }
  await ctx.close();
}

// One picture per format with all of them, to look over
if (!only.length) {
  const files = readdirSync(OUT);
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const [format, columns] of [
    ["square", 4],
    ["story", 8],
    ["landscape", 4],
  ]) {
    const tiles = CONCEPTS.filter((c) => files.includes(`${c}-${format}.png`))
      .map((c) => `<img src="${c}-${format}.png">`)
      .join("");
    writeFileSync(
      `${OUT}overview.html`,
      `<body style="margin:0;background:#0b0a09;display:grid;grid-template-columns:repeat(${columns},1fr);gap:16px;padding:16px">${tiles}</body><style>img{width:100%;border-radius:8px}</style>`,
    );
    await page.goto(pathToFileURL(`${OUT}overview.html`).href);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    const name = format === "square" ? "overview.png" : `overview-${format}.png`;
    await page.screenshot({ path: `${OUT}${name}`, fullPage: true });
    console.log(`✓ ${name}`);
  }
  rmSync(`${OUT}overview.html`);
}
await browser.close();
