#!/usr/bin/env node
/**
 * Build-time database migrator for Vercel.
 *
 * Applies migrations/*.sql (in name order) to DATABASE_URL and records each file in
 * `_cskh_migrations`, so every file runs once and re-running is safe. Runs as the
 * Vercel build command. Without DATABASE_URL it skips, so the build still succeeds
 * before a database is connected.
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) {
  console.log("[migrate] DATABASE_URL not set — skipping. Connect Neon in Vercel → Storage, then redeploy.");
  process.exit(0);
}

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

/** Split a migration file into single statements (the HTTP driver runs one per call). */
function splitStatements(text) {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function main() {
  const sql = neon(databaseUrl);
  await sql.query(
    "CREATE TABLE IF NOT EXISTS _cskh_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const done = new Set((await sql.query("SELECT name FROM _cskh_migrations")).map((r) => r.name));
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  let applied = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const statements = splitStatements(await readFile(join(migrationsDir, file), "utf8"));
    const queries = statements.map((s) => sql.query(s));
    queries.push(
      sql.query("INSERT INTO _cskh_migrations(name, applied_at) VALUES($1, $2)", [file, new Date().toISOString()]),
    );
    // One transaction per file: either every statement and the record land, or none.
    await sql.transaction(queries);
    console.log(`[migrate] applied ${file}`);
    applied++;
  }
  console.log(`[migrate] done — ${applied} migration(s) applied, ${files.length - applied} already up to date.`);
}

main().catch((err) => {
  console.error("[migrate] failed:", err);
  process.exit(1);
});
