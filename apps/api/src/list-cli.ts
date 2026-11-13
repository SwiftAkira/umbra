/**
 * node src/list-cli.ts keygen
 *   A new key pair for the backup server lists: the seed goes into the API's environment
 *   (UMBRA_LIST_SIGNING_KEY), the public key into app builds (repository variable
 *   UMBRA_LIST_KEY). Keep the seed like the pepper: a password manager, never in the repository.
 */
import { randomBytes } from "node:crypto";
import { publicKeyOf, signingKeyFromSeed } from "./backuplist.ts";

if (process.argv[2] !== "keygen") {
  console.error("Usage: node src/list-cli.ts keygen");
  process.exit(1);
}
const seed = randomBytes(32).toString("hex");
console.log(`UMBRA_LIST_SIGNING_KEY=${seed}`);
console.log(`UMBRA_LIST_KEY=${publicKeyOf(signingKeyFromSeed(seed))}`);
