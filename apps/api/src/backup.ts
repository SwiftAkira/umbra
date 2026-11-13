/**
 * Database backups: a consistent copy taken while the API keeps running (SQLite's VACUUM INTO),
 * one file per day, the oldest deleted beyond `keep`.
 *
 * The copy holds hashes of account numbers, which are useless without UMBRA_PEPPER. Keep the
 * pepper backed up somewhere else (a password manager), never next to the database copies.
 */
import { readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const NAME = /^umbra-\d{4}-\d{2}-\d{2}\.db$/;

/** Writes <dir>/umbra-<YYYY-MM-DD>.db (replacing today's, if any) and returns its path */
export function backupDatabase(dbPath: string, dir: string, nowMs: number = Date.now(), keep = 14): string {
  const dest = join(dir, `umbra-${new Date(nowMs).toISOString().slice(0, 10)}.db`);
  const tmp = `${dest}.part`;
  rmSync(tmp, { force: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("VACUUM INTO ?").run(tmp);
  } finally {
    db.close();
  }
  renameSync(tmp, dest);
  const old = readdirSync(dir)
    .filter((f) => NAME.test(f))
    .sort()
    .reverse()
    .slice(Math.max(1, keep));
  for (const f of old) rmSync(join(dir, f), { force: true });
  return dest;
}
