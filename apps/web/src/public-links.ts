/**
 * The pages link to a repository on GitHub for downloads, the written guides, the licence and
 * issues. That's the source repository while it is public. When the source is private, those
 * links have to lead somewhere people can open: the public repository that holds the releases
 * and a copy of the public guides ("owner/name", from the repository variable
 * UMBRA_RELEASES_REPO; see .github/workflows/build.yml and public-docs.yml).
 *
 * Kept free of the DOM: it runs when the site is built.
 */
export const SOURCE_REPO = "https://github.com/SwiftAkira/umbra";

export function publicLinks(html: string, publicRepo: string | undefined): string {
  if (!publicRepo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(publicRepo)) return html;
  // The address itself and everything under it, but not a longer name that merely starts the same
  return html.replace(new RegExp(`${SOURCE_REPO.replaceAll(".", "\\.")}(?![A-Za-z0-9_.-])`, "g"), `https://github.com/${publicRepo}`);
}
