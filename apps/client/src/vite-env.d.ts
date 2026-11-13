/// <reference types="vite/client" />

/** The app version from package.json, set at build time */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Test builds only: where Android looks for updates (the dev-build pre-release, set by CI) */
  readonly VITE_ANDROID_FEED?: string;
  /** The account API (Umbra Cloud), e.g. https://api.example.com; empty = not set up in this build */
  readonly VITE_UMBRA_API?: string;
  /** Sign-up (onboarding) server links, whitespace-separated: used when Umbra Cloud can't be reached */
  readonly VITE_UMBRA_ONBOARDING?: string;
  /**
   * Backup server lists: the public key they're signed with (base64; several, separated by spaces
   * or commas, while the signing key is being replaced), and where to look first
   */
  readonly VITE_UMBRA_LIST_KEY?: string;
  readonly VITE_UMBRA_LIST_URLS?: string;
}
