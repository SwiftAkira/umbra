/**
 * node src/list-cli.ts keygen
 *   A new key pair for the backup server lists: the seed is the private half, the other line
 *   its public half. Keep a seed like the pepper: a password manager, never in the repository.
 *
 * One key: run keygen once; the seed goes into the API's environment (UMBRA_LIST_SIGNING_KEY),
 * the public key into app builds (repository variable UMBRA_LIST_KEY). Simple, but whoever gets
 * the API server gets a key every installed app trusts for good.
 *
 * Two keys (better; src/backuplist.ts, "Two keys"):
 *   1. On your own computer: keygen. This is the ROOT key. Its seed never goes on a server; its
 *      public key goes into app builds (UMBRA_LIST_KEY).
 *   2. keygen again: the SIGNING key. Its seed goes into the API's environment
 *      (UMBRA_LIST_SIGNING_KEY).
 *   3. On your own computer, with the root's seed in the environment:
 *        UMBRA_LIST_ROOT_SEED=<root seed> node src/list-cli.ts delegate <signing public key> [days, default 90]
 *      prints UMBRA_LIST_CERT=…, which goes into the API's environment too. Before it runs out
 *      (the API alerts two weeks ahead), run it again; after a break-in, with a new signing key.
 */
import { randomBytes } from "node:crypto";
import { makeListCert, publicKeyOf, signingKeyFromSeed } from "./backuplist.ts";

const [command, ...args] = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (command === "keygen") {
  const seed = randomBytes(32).toString("hex");
  console.log(`UMBRA_LIST_SIGNING_KEY=${seed}`);
  console.log(`UMBRA_LIST_KEY=${publicKeyOf(signingKeyFromSeed(seed))}`);
} else if (command === "delegate") {
  const [signingPublicKey, daysArg] = args;
  const rootSeed = process.env.UMBRA_LIST_ROOT_SEED ?? "";
  const days = daysArg === undefined ? 90 : Number(daysArg);
  if (!signingPublicKey || !/^[0-9a-f]{64}$/i.test(rootSeed) || !Number.isInteger(days) || days < 1 || days > 400) {
    fail("Usage: UMBRA_LIST_ROOT_SEED=<the root key's seed, 64 hex> node src/list-cli.ts delegate <signing key's public key> [days: 1–400, default 90]");
  }
  try {
    const cert = makeListCert(signingKeyFromSeed(rootSeed), signingPublicKey, Math.floor(Date.now() / 1000) + days * 86400);
    console.log(`UMBRA_LIST_CERT=${JSON.stringify(cert)}`);
    console.error(`Good until ${new Date(cert.not_after * 1000).toISOString().slice(0, 10)}. Apps must be built with the root's public key: UMBRA_LIST_KEY=${cert.root}`);
  } catch (e) {
    fail(`That public key doesn't look right: ${e instanceof Error ? e.message : e}`);
  }
} else {
  fail("Usage: node src/list-cli.ts keygen | delegate <signing key's public key> [days]");
}
