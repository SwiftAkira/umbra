# Contributing to Umbra

Thanks for helping! Bug reports, docs fixes, translations and code are all welcome.

## Ground rules

- **Never paste share links, keys or your server's IP** in issues, PRs or logs. Anyone with a link can use that server.
- Be kind. Many people here use Umbra because their internet isn't free.
- Umbra is licensed under [PolyForm Noncommercial 1.0.0](LICENSE). By contributing you agree your contribution is licensed the same way.

## Set up

You need Node 22, pnpm 10 and Rust (stable). Go 1.26+ only for the mobile bridge.

```bash
pnpm install
pnpm dev                       # UI in the browser with a simulated VPN: http://localhost:1420/?demo&connect
pnpm --filter @umbra/client fetch-core   # Xray + routing rules for your OS (once)
pnpm tauri dev                 # the real desktop app
```

Mobile builds are described in [docs/mobile.md](docs/mobile.md).

## Before you open a PR

```bash
pnpm typecheck
XRAY_BIN=apps/client/src-tauri/binaries/xray-<your-triple> \
XRAY_LOCATION_ASSET=apps/client/src-tauri/resources/core pnpm test   # configs checked by real Xray
apps/server/test/e2e.sh                                              # if you touched the server or config builder
(cd apps/client/src-tauri && cargo check)                            # if you touched Rust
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
