import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const memory = new Map();
const inflight = new Map();
const MAX_MEMORY = 800;

let db = null;

function openDb() {
  if (db) return db;
  const file = process.env.BLOODCLOT_CACHE || "/tmp/bloodclot-cache.sqlite";
  try {
    db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires INTEGER NOT NULL,
        stale INTEGER NOT NULL
      )
    `);
  } catch {
    db = null;
  }
  return db;
}

function remember(key, entry) {
  memory.set(key, entry);
  if (memory.size > MAX_MEMORY) {
    const first = memory.keys().next().value;
    memory.delete(first);
  }
}

function readDisk(key) {
  const store = openDb();
  if (!store) return null;
  try {
    const row = store.prepare("SELECT value, expires, stale FROM kv WHERE key = ?").get(key);
    if (!row) return null;
    return { value: JSON.parse(row.value), expires: Number(row.expires), stale: Number(row.stale) };
  } catch {
    return null;
  }
}

function writeDisk(key, entry) {
  const store = openDb();
  if (!store) return;
  try {
    store
      .prepare(
        "INSERT INTO kv(key, value, expires, stale) VALUES(?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires, stale = excluded.stale",
      )
      .run(key, JSON.stringify(entry.value), entry.expires, entry.stale);
  } catch {
    // Cache writes are best-effort. A failed write must not fail the scan.
  }
}

function lookup(key) {
  const hit = memory.get(key) || readDisk(key);
  if (!hit) return null;
  if (!memory.has(key)) remember(key, hit);
  return hit;
}

export function cacheGet(key) {
  const hit = lookup(key);
  if (!hit) return null;
  if (Date.now() > hit.expires) return null;
  return hit.value;
}

export function cacheGetStale(key) {
  const hit = lookup(key);
  if (!hit) return null;
  if (Date.now() > hit.stale) return null;
  return { value: hit.value, fresh: Date.now() <= hit.expires };
}

export function cacheSet(key, value, ttlMs, staleMs = ttlMs) {
  const now = Date.now();
  const entry = { value, expires: now + ttlMs, stale: now + Math.max(ttlMs, staleMs) };
  remember(key, entry);
  writeDisk(key, entry);
}

export function coalesce(key, fn) {
  const pending = inflight.get(key);
  if (pending) return pending;
  const job = Promise.resolve()
    .then(fn)
    .finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

export function cacheWrap(key, ttlMs, fn, shouldCache = () => true, staleMs = ttlMs) {
  const hit = cacheGet(key);
  if (hit !== null) return Promise.resolve(hit);
  return coalesce(`wrap:${key}`, async () => {
    const again = cacheGet(key);
    if (again !== null) return again;
    const value = await fn();
    if (shouldCache(value)) cacheSet(key, value, ttlMs, staleMs);
    return value;
  });
}

export function cacheStats() {
  return { memory: memory.size, inflight: inflight.size, disk: Boolean(openDb()) };
}
