# Updates

On macOS, Windows, Linux and Android, Umbra keeps itself up to date, the way Wave does. On a
computer:

1. A little while after it starts, and every six hours, it checks for a new release.
2. If there is one, it downloads it quietly in the background.
3. **Update ready · Restart to install** appears in the sidebar (and under *Settings → About*).
   Click it to restart into the new version now. If you were connected, Umbra disconnects first
   and connects again once the new version is running.
4. Otherwise it installs itself the next time you quit Umbra.

Turn off *Settings → About → Update automatically* to only be told about new versions, and choose
when to download them.

Every update is signed, and the app refuses anything that isn't signed with the project's own key,
so a tampered download can't be installed even if someone swaps the file.

**Android** (from 0.1.5) updates itself too, like Wave's phone app:

1. It checks for a new release a little while after it starts and every six hours, and downloads
   it by itself on Wi-Fi (on mobile data only when you tap *Check now*).
2. The download is kept only if its SHA-256 matches the release's `android-update.json`, and
   Android itself refuses an APK that isn't signed with the same key as the installed app.
3. Installing a new version ends the app, so it **never installs while you're connected**. It
   installs a few minutes after you leave Umbra while you're disconnected (quietly, on Android 12
   and later), or when you tap **Update ready** above the tabs (or *Install* under *Settings →
   About*). If you were connected, Umbra disconnects for the update and the VPN comes back by
   itself once the new version is in.
4. The first time, Android asks you to allow Umbra to install apps, and to confirm the update.
   After that, updates that install while you're away don't ask again.

Downloads and checks go through the tunnel while you're connected, so they work where GitHub is
blocked. Versions before 0.1.5 can't update themselves: install 0.1.5 by hand once.

**iPhone:** the build is signed by you, so you re-sign the new version.

**Linux:** updates work for the AppImage. If you installed the `.deb`, install the new `.deb` instead.

## Setting it up (maintainers, once)

The signing key never leaves your computer and GitHub's secret store. Until it's set, builds work
exactly as before; they just can't update themselves.

1. On your computer (needs Node.js), create the key pair. Pick a password when it asks:

   ```bash
   npx @tauri-apps/cli@2 signer generate -w ~/.tauri/umbra-updater.key
   ```

   This makes `~/.tauri/umbra-updater.key` (private, keep it secret and backed up, e.g. in your
   password manager) and `~/.tauri/umbra-updater.key.pub` (public).

2. In the repository on GitHub: **Settings → Secrets and variables → Actions**.
   - **Secrets** tab, *New repository secret*, twice:
     - `TAURI_SIGNING_PRIVATE_KEY`: the contents of `~/.tauri/umbra-updater.key`
       (on a Mac: `pbcopy < ~/.tauri/umbra-updater.key`, then paste)
     - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: the password from step 1
   - **Variables** tab, *New repository variable*:
     - `TAURI_UPDATER_PUBKEY`: the contents of `~/.tauri/umbra-updater.key.pub`

3. Release as usual (bump the version, add the changelog section, push to `main`). The build log
   says *"This build can update itself"*, and the release gets a `latest.json` next to the
   installers. That's the file installed apps check.

The first release built this way still has to be installed by hand once, because older versions
don't contain the updater yet. Every release after that arrives by itself.

**Don't lose the private key.** Apps only accept updates signed with it, so a new key means
everyone has to download the next version by hand once.

## How it works

- The app uses Tauri's [updater plugin](https://v2.tauri.app/plugin/updater/). CI writes the
  public key and the address of `latest.json` into the build (`src-tauri/updater.conf.json`) only
  when the secrets above exist; without them the app has no updater at all.
- `bundle.createUpdaterArtifacts` makes the update packages: `.app.tar.gz` on macOS, the NSIS and
  MSI installers on Windows, the AppImage on Linux, each with a `.sig` signature.
- The release job collects them into `latest.json` (version, release notes, and a download address
  plus signature per platform) and publishes it with the release. Apps look for it at
  `releases/latest/download/latest.json`.
