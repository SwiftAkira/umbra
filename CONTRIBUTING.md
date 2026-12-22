# Contributing to Umbra

Thanks for helping! Bug reports, docs fixes, translations and code are all welcome.

## Ground rules

- **Never paste share links, keys or your server's IP** in issues, PRs or logs. Anyone with a link can use that server.
- Be kind. Many people here use Umbra because their internet isn't free.
- By opening a pull request you agree to the [contributor terms](#contributor-terms) below.

## Set up

You need Node 22, pnpm 10 and Rust (stable). Go 1.27+ builds the mobile bridge and the macOS sidecar.

```bash
pnpm install
pnpm dev                       # UI in the browser with a simulated VPN: http://localhost:1420/?demo&connect
pnpm --filter @umbra/client fetch-core   # Xray + routing rules for your OS (once)
pnpm tauri dev                 # the real desktop app
```

Mobile builds are described in [docs/building-mobile.md](docs/building-mobile.md).

## Before you open a PR

```bash
pnpm typecheck
XRAY_BIN=apps/client/src-tauri/binaries/xray-<your-triple> \
XRAY_LOCATION_ASSET=apps/client/src-tauri/resources/core pnpm test   # configs checked by real Xray
apps/server/test/e2e.sh                                              # if you touched the server or config builder
(cd apps/client/src-tauri && cargo check)                            # if you touched Rust
(cd apps/client/native/xraybridge && go test -race ./...)             # mobile and macOS transport
```

CI runs all of this plus builds every app (macOS, Windows, Linux, Android, iOS) on every push, so
you'll see quickly if something breaks on a platform you don't have.

## Where things live

| Area | Path |
| --- | --- |
| UI (React + Motion) | `apps/client/src` |
| Design tokens, dither engine | `apps/client/src/styles/tokens.css`, `apps/client/src/lib/dither.ts` |
| Share links → Xray config | `packages/xray-config` |
| Desktop VPN engine (Rust) | `apps/client/tauri-plugin-vpn/src/desktop` |
| Android / iOS VPN | `apps/client/tauri-plugin-vpn/{android,ios}`, `apps/client/native/xraybridge` |
| Server installer + `umbra` CLI | `apps/server/install.sh` |

## Style

- Keep the UI friendly and plain-spoken: no jargon on screen unless it's in a "technical details" spot.
- Keep it discreet: no loud colours, no "VPN!" banners.
- Small focused PRs with a clear "why" beat big ones.

## Releasing (maintainers)

1. Bump the version in `apps/client/src-tauri/tauri.conf.json`, the `package.json`s of
   `apps/client` and `packages/xray-config`, both `Cargo.toml`s and `UMBRA_VERSION` in
   `apps/server/install.sh`.
2. Add a `## [x.y.z]` section to `CHANGELOG.md`; it becomes the release notes.
3. Push to `main`. CI builds every app, tags the commit `vx.y.z` and publishes the release.
   With the update signing key set up ([docs/updates.md](docs/updates.md)), the desktop apps
   pick the new version up by themselves.

## Contributor terms

Umbra is free for noncommercial use under [PolyForm Noncommercial 1.0.0](LICENSE.md), and its
author also offers commercial licenses. For both to keep working, every contribution comes with
these terms. By opening a pull request you agree that:

1. **It's yours to give.** You wrote the contribution, or have the right to submit it, and it
   contains nothing under a license that conflicts with these terms.
2. **You keep your copyright.** You grant SwiftAkira a perpetual, worldwide, non-exclusive,
   royalty-free, irrevocable license, under your copyright and any patents your contribution
   would infringe, to use, copy, modify, distribute and sublicense it, and to license it under any
   terms, including commercial ones.
3. **Everyone else** receives your contribution under the PolyForm Noncommercial License 1.0.0,
   like the rest of Umbra.
