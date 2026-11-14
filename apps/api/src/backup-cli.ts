/**
 * node src/backup-cli.ts <backup dir> [days to keep, default 14]
 * Backs up $UMBRA_DB (default umbra.db); run daily by deploy/umbra-api-backup.timer.
 */
import { backupDatabase } from "./backup.ts";

const [dir, keepArg] = process.argv.slice(2);
if (!dir) {
  console.error("Usage: node src/backup-cli.ts <backup dir> [days to keep]");
  process.exit(1);
}
const keep = keepArg ? Number(keepArg) : 14;
if (!Number.isInteger(keep) || keep < 1) {
  console.error("Days to keep must be a whole number of at least 1");
  process.exit(1);
}
console.log(`Backed up to ${backupDatabase(process.env.UMBRA_DB || "umbra.db", dir, Date.now(), keep)}`);
