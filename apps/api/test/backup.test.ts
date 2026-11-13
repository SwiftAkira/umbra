import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { backupDatabase } from "../src/backup.ts";
import { Store } from "../src/store.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "umbra-backup-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

it("copies the database while it's open, one file a day, keeping the newest", () => {
  const dbPath = join(tmp(), "umbra.db");
  const store = new Store(dbPath); // stays open, as with the API running
  store.createAccount("acc_1", "hash", "2026-11-13");
  const out = tmp();
  const day = (d: string) => Date.parse(`${d}T03:17:00Z`);

  const first = backupDatabase(dbPath, out, day("2026-11-10"), 2);
  expect(first).toBe(join(out, "umbra-2026-11-10.db"));
  const copy = new DatabaseSync(first, { readOnly: true });
  expect(copy.prepare("SELECT id FROM accounts").all()).toEqual([{ id: "acc_1" }]);
  copy.close();

  backupDatabase(dbPath, out, day("2026-11-11"), 2);
  backupDatabase(dbPath, out, day("2026-11-12"), 2);
  backupDatabase(dbPath, out, day("2026-11-12"), 2); // twice the same day: replaced, not doubled
  expect(readdirSync(out).sort()).toEqual(["umbra-2026-11-11.db", "umbra-2026-11-12.db"]);
  store.close();
});
