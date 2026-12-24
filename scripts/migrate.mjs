import { migratePostgres } from "../src/db.mjs";

const url = process.env.DATABASE_URL?.trim() ?? "";
if (!url) {
  console.log("migrate: nothing to do");
  process.exit(0);
}
await migratePostgres();
console.log("migrate: applied");
