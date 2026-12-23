#!/usr/bin/env node
/**
 * Prepares everything the app bundles but doesn't keep in git:
 *   - the Xray-core binary for the target platform  → src-tauri/binaries/xray-<target-triple>[.exe]
 *   - geoip.dat / geosite.dat (China-tuned rules)    → src-tauri/resources/core/  (+ Android assets)
 *   - wintun.dll (Windows only, for whole-device mode) → src-tauri/resources/windows/
 *
 * Usage:
 *   pnpm fetch-core                       # for this computer
 *   pnpm fetch-core --target aarch64-apple-darwin
 *   pnpm fetch-core --geo-only            # only refresh the rule files
 *
 * Every download is checked against a SHA-256 checksum.
 */
import { createHash } from "node:crypto";
import { execFileSync, execSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

export const XRAY_VERSION = "v26.12.22";
const WINTUN = {
  url: "https://www.wintun.net/builds/wintun-0.14.1.zip",
  sha256: "07c256185d6ee3652e09fa55c0b673e2624b565e02c4b9091c79ca7d2f24ef51",
};
// A release that was checked, not "latest": from 202612172205 on, geosite:cn lost the China
// copies of global services (about 690 entries: Apple's App Store CDN, Steam and Epic downloads,
// Trip.com's CDN…), which would send them through the tunnel (Loyalsoldier/v2ray-rules-dat#538).
// To move on: compare geosite:cn of the new release with this one, then change the tag.
const GEO_RELEASE = "202612162203";
const GEO_BASE = `https://github.com/Loyalsoldier/v2ray-rules-dat/releases/download/${GEO_RELEASE}`;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tauri = join(root, "src-tauri");
const androidAssets = join(root, "tauri-plugin-vpn", "android", "src", "main", "assets", "xray");

/** Rust target triple → Xray release asset */
const ASSETS = {
  "x86_64-pc-windows-msvc": "Xray-windows-64.zip",
  "aarch64-pc-windows-msvc": "Xray-windows-arm64-v8a.zip",
  "x86_64-apple-darwin": "Xray-macos-64.zip",
  "aarch64-apple-darwin": "Xray-macos-arm64-v8a.zip",
  "x86_64-unknown-linux-gnu": "Xray-linux-64.zip",
  "aarch64-unknown-linux-gnu": "Xray-linux-arm64-v8a.zip",
};

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

function hostTriple() {
  try {
    const out = execSync("rustc -vV", { encoding: "utf8" });
    return /host: (\S+)/.exec(out)?.[1];
  } catch {
    const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
    return {
      win32: `${arch}-pc-windows-msvc`,
      darwin: `${arch}-apple-darwin`,
      linux: `${arch}-unknown-linux-gnu`,
    }[process.platform];
  }
}

async function download(url) {
  process.stdout.write(`  ↓ ${url}\n`);
  const res = await fetch(url, { redirect: "follow", headers: { "user-agent": "umbra-fetch-core" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function verify(buf, expected, what) {
  const got = sha256(buf);
  if (got !== expected.toLowerCase()) throw new Error(`Checksum mismatch for ${what}\n  expected ${expected}\n  got      ${got}`);
  process.stdout.write(`  ✓ sha256 ok (${what})\n`);
}

/** Minimal ZIP reader (stored + deflate), enough for the release archives. */
function unzip(buf) {
  const files = new Map();
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("Not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Bad zip central directory");
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    if (!name.endsWith("/")) files.set(name, method === 0 ? Buffer.from(data) : inflateRawSync(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** Xray publishes "<asset>.dgst" files with lines like "SHA2-256= <hex>" */
function sha256FromDgst(text) {
  const m = /SHA2?-?256[^=]*=\s*([0-9a-f]{64})/i.exec(text);
  if (!m) throw new Error("No SHA-256 in .dgst file");
  return m[1];
}

function write(path, buf, mode) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buf);
  if (mode) chmodSync(path, mode);
  process.stdout.write(`  → ${path.replace(root + "/", "")}\n`);
}

// Build the same pinned Go module as Android so the macOS sidecar can
// schedule streams inside the selected outbound. No extra local proxy.
function buildMacCore(triple) {
  const arch = { "aarch64-apple-darwin": "arm64", "x86_64-apple-darwin": "amd64" }[triple];
  if (!arch) throw new Error(`Unsupported macOS target: ${triple}`);
  const dir = join(tauri, "binaries");
  mkdirSync(dir, { recursive: true });
  console.log(`Building the Umbra Xray sidecar for ${triple}`);
  execFileSync("go", [
    "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid=",
    "-o", join(dir, `xray-${triple}`), "./cmd/umbra-xray",
  ], {
    cwd: join(root, "native", "xraybridge"),
    env: { ...process.env, GOOS: "darwin", GOARCH: arch, CGO_ENABLED: "0" },
    stdio: "inherit",
  });
}

async function fetchXray(triple, rulesOnly = false) {
  const asset = ASSETS[triple];
  if (!asset) throw new Error(`No Xray build for ${triple}. Known: ${Object.keys(ASSETS).join(", ")}`);
  const base = `https://github.com/XTLS/Xray-core/releases/download/${XRAY_VERSION}`;
  console.log(`\nXray ${XRAY_VERSION} for ${triple}`);
  const [zip, dgst] = await Promise.all([download(`${base}/${asset}`), download(`${base}/${asset}.dgst`)]);
  verify(zip, sha256FromDgst(dgst.toString("utf8")), asset);
  const files = unzip(zip);
  const win = triple.includes("windows");
  const bin = files.get(win ? "xray.exe" : "xray");
  if (!bin) throw new Error(`xray binary not found in ${asset}`);
  if (!rulesOnly) write(join(tauri, "binaries", `xray-${triple}${win ? ".exe" : ""}`), bin, 0o755);
  // Fallback rule files in case the Loyalsoldier download fails
  return { geoip: files.get("geoip.dat"), geosite: files.get("geosite.dat") };
}

async function fetchGeo(fallback, macTarget) {
  console.log("\nRouting rules (Loyalsoldier/v2ray-rules-dat – better China lists)");
  const out = {};
  for (const name of ["geoip.dat", "geosite.dat"]) {
    try {
      const [dat, sum] = await Promise.all([download(`${GEO_BASE}/${name}`), download(`${GEO_BASE}/${name}.sha256sum`)]);
      verify(dat, sum.toString("utf8").trim().split(/\s+/)[0], name);
      out[name] = dat;
    } catch (e) {
      if (!fallback && macTarget) fallback = await fetchXray(macTarget, true);
      const fb = fallback?.[name.replace(".dat", "")];
      if (!fb) throw e;
      console.warn(`  ! ${e.message} – using the copy bundled with Xray`);
      out[name] = fb;
    }
  }
  for (const [name, buf] of Object.entries(out)) {
    write(join(tauri, "resources", "core", name), buf);
    write(join(androidAssets, name), buf);
  }
}

async function fetchWintun(triple) {
  console.log("\nWintun (Windows TUN driver)");
  const zip = await download(WINTUN.url);
  verify(zip, WINTUN.sha256, "wintun-0.14.1.zip");
  const arch = triple.startsWith("aarch64") ? "arm64" : "amd64";
  const dll = unzip(zip).get(`wintun/bin/${arch}/wintun.dll`);
  if (!dll) throw new Error("wintun.dll not found");
  write(join(tauri, "resources", "windows", "wintun.dll"), dll);
}

async function main() {
  const triple = opt("--target") ?? process.env.TAURI_ENV_TARGET_TRIPLE ?? hostTriple();
  if (!triple) throw new Error("Couldn't detect the target platform – pass --target <rust-triple>");
  const macTarget = triple.endsWith("-apple-darwin") && !flag("--geo-only") ? triple : undefined;
  let fallback;
  if (!flag("--geo-only")) {
    if (macTarget) buildMacCore(macTarget);
    else fallback = await fetchXray(triple);
    if (triple.includes("windows")) await fetchWintun(triple);
  }
  await fetchGeo(fallback, macTarget);
  // Make sure the folders Tauri expects exist even when nothing else was fetched
  for (const d of [join(tauri, "binaries"), join(tauri, "resources", "core")]) if (!existsSync(d)) mkdirSync(d, { recursive: true });
  console.log("\nDone. You can now run `pnpm tauri dev` or `pnpm tauri build`.\n");
}

// Allow `copyFileSync` import to stay for future use without lint noise
void copyFileSync;

main().catch((e) => {
  console.error(`\n✗ ${e.message}\n`);
  process.exit(1);
});
