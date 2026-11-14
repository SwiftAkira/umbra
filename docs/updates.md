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

**Who gets to use the keys.** Only builds of `main`, `dev` and `v*` tags are signed (with the
update key, and on Android with the keystore from [building-mobile.md](building-mobile.md#android-signing)). Every
other branch builds the same apps without them: no in-app updates, and an Android app signed with
a one-off key that won't install over the real one. So whoever can push to `main` or `dev`, or
push a `v*` tag, can publish something every installed app accepts. Protect those in **Settings →
Rules → Rulesets**: pull requests with a review for `main` and `dev`, and only the owners may
create `v*` tags. For more, move the signing secrets into an
[environment](https://docs.github.com/en/actions/deployment/targeting-different-environments/using-environments-for-deployment)
with required reviewers, so each signed build waits for a click.

## How it works

- The app uses Tauri's [updater plugin](https://v2.tauri.app/plugin/updater/). CI writes the
  public key and the address of `latest.json` into the build (`src-tauri/updater.conf.json`) only
  when the secrets above exist; without them the app has no updater at all.
- `bundle.createUpdaterArtifacts` makes the update packages: `.app.tar.gz` on macOS, the NSIS and
  MSI installers on Windows, the AppImage on Linux, each with a `.sig` signature.
- The release job collects them into `latest.json` (version, release notes, and a download address
  plus signature per platform) and publishes it with the release. Apps look for it at
  `releases/latest/download/latest.json`.
- What the signature covers: the update package, not `latest.json` or the version in it. Someone
  who could change the release's files (but doesn't have the key) could therefore offer an older
  signed build as if it were new; they couldn't offer anything the key never signed. Test builds
  are signed with the same key, so the same goes for those. Both need write access to the
  repository's releases, which is why the rules above matter. On Android the system also refuses
  an older build over a newer one.

## Test builds (the dev branch)

Every push to `dev` builds every app and replaces the
[`dev-build` pre-release](https://github.com/SwiftAkira/umbra/releases/tag/dev-build) with the new
installers, so you can try a version before it goes out to everyone.

- **Numbered after the last release:** with 0.1.5 released, test builds are `0.1.6-<run>`, e.g.
  `0.1.6-42`. Each one is newer than the test build before it.
- **They update to newer test builds only.** Their updater looks at the `dev-build` pre-release's
  `latest.json` and `android-update.json` (Android's feed writes it as `0.1.6.42`, the same number
  with a dot). They're signed with the same keys as releases, so a test build installs straight
  over the public app.
- **The public never gets them.** A pre-release is never "latest", so the README's download links
  and the public apps' update checks (`releases/latest/...`) skip it.
- **Back to the public version:** install it from the
  [latest release](https://github.com/SwiftAkira/umbra/releases/latest); a test build never switches
  back by itself. Once that release is newer than your test build (0.1.6 after 0.1.6-42), it installs
  over it. To go back to an *older* release, Android needs the app uninstalled first, which removes
  your servers from it, so keep your links.

Releasing works as before: merge `dev` into `main` with the version bumped and the changelog
section added, and `main` publishes the release.

## A private source repository

The source is private (since 14 November 2026) while the apps, the website and the installer
stay public. Three things used to depend on the repository being public; each has a public home
of its own:

| What | Its public home | How |
| --- | --- | --- |
| The website, checkout and "add this device" pages | GitHub Pages | Works from a private repository on a paid GitHub plan (Pro or above) |
| The server installer | `https://swiftakira.github.io/umbra/install.sh` | The website carries a copy of `apps/server/install.sh` from `main` (pages.yml). The install command, `umbra update` and the servers that rotation creates all use that address |
| Installers, `latest.json`, `android-update.json` | The public repository `SwiftAkira/umbra-releases` | Repository variable `UMBRA_RELEASES_REPO` (owner/name) and secret `RELEASES_TOKEN`; apps are built to look for updates there (build.yml) |
| The front page, the guides, the licence, the changelog, the security policy | The same public repository | Copied from here by public-docs.yml whenever they change on `main`. The front page is `.github/public/README.md`; `docs/mobile.md` is the public guide to installing on phones (building them is in `docs/building-mobile.md`, which stays here) |

Umbra is free for personal use and **not open source**: nothing public says it is. The website's
build refuses to deploy a page that claims it, or one that links into this repository
(pages.yml).

How it went private, in this order (kept for the next time something moves):

1. Make an empty public repository for the releases (for example `umbra-releases`), with a
   README so it has a first commit, Issues switched on if you want public bug reports, and
   private vulnerability reporting switched on (Settings → Advanced Security): the security
   policy sends reports there.
2. Make a fine-grained token (GitHub → Settings → Developer settings) that can only reach that
   repository, with **Contents: read and write**. Add it here as the secret `RELEASES_TOKEN`, and
   the repository's name as the variable `UMBRA_RELEASES_REPO`. A run keeps the variables it
   started with, so set both before the push whose build should use them; the next push to `dev`
   then publishes its test build to both repositories, which shows the token works before a
   release depends on it.
3. Run **Actions → Public guides → Run workflow** once: it copies the licence, the changelog,
   the security policy, the three guides the website links to and the public repository's front
   page (`.github/public/README.md`) into the public repository (and again whenever they change
   on `main`).
4. Publish one release from `main` **while this repository is still public**. It goes to both
   repositories: apps installed earlier find it at the old address, and from that version on they
   look at the new one. Push to `dev` too, for the test builds. Give people a few days to update.
5. Merge to `main` so the website is rebuilt: its download links then lead to the public
   repository and it serves the installer.
6. Settings → General → Change visibility → Private. Check Settings → Pages afterwards: the site
   should still be published.

After that:

- Apps that never updated past step 4 stop being offered updates; they need the next version
  installed by hand once. The switch came about three hours after 0.1.6 instead of days, so
  that is every app that was on 0.1.5 or older then (0.1.7's notes say so).
- A server whose `umbra` tool is older than 0.1.6 downloads updates from the old address: run
  the install command from the website on it once (it keeps the server's keys and devices).
- A release now goes to the public repository only, and so does the `dev` test build. The
  release job tags the released commit here, so this repository still records which commit each
  version came from (and a later push to `main` doesn't publish the same version again).
- A test build's public notes no longer list the commit messages since the last release: they
  would publish what this repository is working on.
- The installer can't be fetched at a commit any more (that needed a public repository): new
  fleet servers get the website's copy, checked against `UMBRA_INSTALLER_SHA256`.
- Builds count against the account's Actions minutes, and macOS minutes count tenfold. A push to
  `dev` or `main` builds every app (two Macs and the iPhone build among them); pull requests are
  built once. If the minutes run short, the first things to drop from `dev` are the Intel Mac and
  iPhone builds.
- Artifacts count against the account's storage (about 330 MB for one build of every app), and
  when it is full GitHub refuses uploads: no app builds, no release, no website deploy. That
  happened hours after the switch, with ninety days of builds stored from when the repository
  was public. Since then a pull request's build uploads no installers, a published build
  deletes its artifacts once they are in the release, and the rest are kept for a day. **Clean
  up artifacts** (Actions → Run workflow) deletes everything that finished runs left behind;
  GitHub takes 6 to 12 hours to count the space as free again, unless the account's budget for
  Actions allows going over in the meantime.
- Private vulnerability reports go through GitHub's advisories, which need a public repository:
  the copy of SECURITY.md in the public repository links to that repository's advisories, so
  private vulnerability reporting has to be switched on there (step 1).
- What was public stays out there: the repository was public before, and the apps and the
  installer are public by nature. Private keeps what comes next to yourself, above all the
  account API and the notes on how the service is run.
