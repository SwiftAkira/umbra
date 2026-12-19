# Umbra (source)

This repository is **private**: it holds the source of Umbra's apps, the server installer, the
website and the account API, and the notes on how the service is run. Start with
[docs/progress.md](docs/progress.md): what's done, what's next, and the decisions behind them.

What the public sees lives elsewhere, and is built from here:

| What | Where | Built from |
| --- | --- | --- |
| The website, checkout and "add this device" pages | https://swiftakira.github.io/umbra/ | `apps/web`, on every push to `main` (pages.yml) |
| The server installer | https://swiftakira.github.io/umbra/install.sh | `apps/server/install.sh` on `main`, copied by the website's build |
| Releases of the apps, and their update feeds | [SwiftAkira/umbra-releases](https://github.com/SwiftAkira/umbra-releases/releases) | build.yml: a release when `main` carries a new version, a test build on every push to `dev` |
| The public front page, the guides, the licence, the changelog, the security policy | [SwiftAkira/umbra-releases](https://github.com/SwiftAkira/umbra-releases) | `.github/public/README.md`, `docs/server-setup.md`, `docs/mobile.md`, `docs/anti-censorship.md`, `LICENSE.md`, `NOTICE`, `CHANGELOG.md`, `SECURITY.md`, copied by public-docs.yml |

Nothing public may link to a file that only exists here. Umbra is free for personal use, and it
is not open source: public pages say the first and never claim the second.

## What's where

```
apps/
  client/                 the app: Tauri 2 + React + Motion, one codebase for 5 platforms
    src/                  UI, with a simulated engine so it runs in a plain browser
    src-tauri/            app shell
    tauri-plugin-vpn/     VPN engine: Rust (desktop) · Kotlin VpnService · Swift Packet Tunnel
    native/xraybridge/    Xray-core as a library for Android and iOS (gomobile)
  server/
    install.sh            the one-command installer, which then becomes the `umbra` tool
    test/e2e.sh           installs a server in a sandbox and tunnels through every protocol
  api/                    the account API for Umbra Cloud (Hono + SQLite)
  web/                    the website (GSAP + Lenis), deployed to GitHub Pages
packages/
  xray-config/            share-link parser + Xray config builder, validated against real Xray
docs/                     progress and decisions · updates and releases · fleet · testing · the public guides
```

```bash
pnpm install
pnpm dev                    # the UI in your browser with a simulated VPN (try /?demo&connect)
pnpm demo                   # the app against a local account API with a stand-in for payments
pnpm web                    # the website at http://localhost:5180
pnpm tauri dev              # the real desktop app (run `pnpm fetch-core` once first)
pnpm typecheck && pnpm test # set XRAY_BIN to validate configs with real Xray
apps/server/test/e2e.sh     # full server ⇄ app tunnel test
```

## The docs

- [progress.md](docs/progress.md): done, next, decisions
- [updates.md](docs/updates.md): versions, releases, test builds, and how the source stays private
- [testing.md](docs/testing.md): running everything locally
- [fleet.md](docs/fleet.md): Umbra Cloud's servers
- [building-mobile.md](docs/building-mobile.md): building the Android and iPhone apps
- [review-handoff.md](docs/review-handoff.md): the security review, and what's still open
- Public, copied to the releases repository: [server-setup.md](docs/server-setup.md),
  [mobile.md](docs/mobile.md), [anti-censorship.md](docs/anti-censorship.md)

Work happens on `dev`; every push there publishes a test build. [CONTRIBUTING.md](CONTRIBUTING.md)
has the conventions.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md) covers what is released: free for personal and other
noncommercial use. Third-party components keep their own licenses; see [NOTICE](NOTICE).
