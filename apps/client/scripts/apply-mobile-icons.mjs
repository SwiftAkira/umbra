#!/usr/bin/env node
/**
 * `tauri android init` / `tauri ios init` generate their projects with Tauri's
 * placeholder icons. This copies Umbra's icons over them:
 *
 *   node scripts/apply-mobile-icons.mjs android   adaptive icon + themed (monochrome) layer
 *   node scripts/apply-mobile-icons.mjs ios       iOS 18 light / dark / tinted app icon
 *
 * Run from apps/client after the matching `init`.
 */
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const which = process.argv[2];
const icons = "src-tauri/icons";

if (which === "android") {
  const res = "src-tauri/gen/android/app/src/main/res";
  if (!existsSync(res)) throw new Error(`${res} not found: run \`pnpm tauri android init\` first`);
  // Template leftovers that would shadow ours (the drawable-v24 robot wins on API 24+)
  rmSync(join(res, "drawable-v24/ic_launcher_foreground.xml"), { force: true });
  for (const dir of readdirSync(res)) {
    if (dir.startsWith("mipmap-")) rmSync(join(res, dir, "ic_launcher_foreground.png"), { force: true });
  }
  cpSync(join(icons, "android"), res, { recursive: true });
  console.log("Android: Umbra adaptive icon installed");
} else if (which === "ios") {
  const set = "src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset";
  if (!existsSync("src-tauri/gen/apple")) throw new Error("src-tauri/gen/apple not found: run `pnpm tauri ios init` first");
  rmSync(set, { recursive: true, force: true });
  cpSync(join(icons, "ios/AppIcon.appiconset"), set, { recursive: true });
  console.log("iOS: Umbra app icon (light, dark, tinted) installed");
} else {
  console.error("usage: node scripts/apply-mobile-icons.mjs android|ios");
  process.exit(1);
}
