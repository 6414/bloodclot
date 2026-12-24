import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND } from "./src/brand.mjs";
import { cacheGet } from "./src/cache.mjs";
import { isMint } from "./src/collect.mjs";
import { migratePostgres, sql } from "./src/db.mjs";
import { cachedScan, diffAgainstLatest, runScan } from "./src/scan.mjs";
import { saveSnapshot, snapshotView } from "./src/snapshots.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, "public");
const PORT = Number(process.env.PORT || 3000);

const EXAMPLES = [
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "WIF", mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm" },
  { symbol: "POPCAT", mint: "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr" },
  { symbol: "BOME", mint: "ukHH6c7mMyiWCf1b9pnWe25TSpkDDt3H5pQZgZ74J82" },
];

const hits = new Map();
function allow(ip) {
  const now = Date.now();
  const row = hits.get(ip) || [];
  const recent = row.filter((t) => now - t < 60_000);
  if (recent.length >= 8) {
    hits.set(ip, recent);
    return false;
  }
  recent.push(now);
  hits.set(ip, recent);
  return true;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "cache-control": "no-store", ...headers });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { "content-type": "application/json; charset=utf-8" });
}

function serveFile(res, filePath) {
  if (!filePath.startsWith(publicDir)) {
    send(res, 403, "forbidden");
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      send(res, 404, "not found");
      return;
    }
    const ext = path.extname(filePath);
    const cache = ext === ".html" || ext === ".css" || ext === ".js" ? "no-store" : "public, max-age=60";
    send(res, 200, data, { "content-type": MIME[ext] || "application/octet-stream", "cache-control": cache });
  });
}

function scanMintFromPath(pathname) {
  const stream = pathname.match(/^\/api\/scan\/([^/]+)\/stream$/);
  if (stream) return { mint: decodeURIComponent(stream[1]).trim(), stream: true };
  if (pathname.startsWith("/api/scan/")) {
    return { mint: decodeURIComponent(pathname.slice("/api/scan/".length)).trim(), stream: false };
  }
  return null;
}

function scanCached(mint) {
  return Boolean(cacheGet(`scan:v5:${mint}`));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
  const ip = req.socket.remoteAddress || "local";

  if (url.pathname === "/api/health") {
    sendJson(res, 200, { ok: true, brand: BRAND.display });
    return;
  }
  if (url.pathname === "/api/examples") {
    sendJson(res, 200, { examples: EXAMPLES, brand: BRAND });
    return;
  }

  const compare = url.pathname.match(/^\/api\/compare\/([^/]+)\/([^/]+)$/);
  if (compare) {
    const a = decodeURIComponent(compare[1]).trim();
    const b = decodeURIComponent(compare[2]).trim();
    if (!isMint(a) || !isMint(b)) {
      sendJson(res, 400, { ok: false, error: "invalid mint address" });
      return;
    }
    if ((!scanCached(a) || !scanCached(b)) && !allow(ip)) {
      sendJson(res, 429, { ok: false, error: "scan rate limit: wait a minute and retry" });
      return;
    }
    try {
      const left = await runScan(a);
      const right = await runScan(b);
      sendJson(res, 200, { ok: true, left, right });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: "compare failed", detail: String(err?.message || err) });
    }
    return;
  }

  const baseline = url.pathname.match(/^\/api\/snapshot\/([^/]+)$/);
  if (baseline && req.method === "POST") {
    const mint = decodeURIComponent(baseline[1]).trim();
    if (!isMint(mint)) {
      sendJson(res, 400, { ok: false, error: "invalid mint address" });
      return;
    }
    try {
      let payload = cachedScan(mint);
      if (!payload?.scan?.ok) {
        if (!allow(ip)) {
          sendJson(res, 429, { ok: false, error: "scan rate limit: wait a minute and retry" });
          return;
        }
        payload = await runScan(mint);
      }
      const saved = await saveSnapshot(mint, payload.scan, { kind: "baseline", supply: payload.collected?.supply || "0" });
      const history = await diffAgainstLatest(mint, payload.scan, payload.collected?.supply);
      sendJson(res, 200, { ok: true, baseline: snapshotView(saved), prior: history.prior, diff: history.diff });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: "snapshot failed", detail: String(err?.message || err) });
    }
    return;
  }

  const scanReq = scanMintFromPath(url.pathname);
  if (scanReq) {
    const { mint, stream } = scanReq;
    if (!isMint(mint)) {
      sendJson(res, 400, { ok: false, error: "invalid mint address" });
      return;
    }
    if (!scanCached(mint) && !allow(ip)) {
      sendJson(res, 429, { ok: false, error: "scan rate limit: wait a minute and retry" });
      return;
    }
    if (stream) {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const emit = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      try {
        await runScan(mint, emit);
      } catch (err) {
        emit("error", { ok: false, error: "scan failed", detail: String(err?.message || err) });
      }
      res.end();
      return;
    }
    try {
      const payload = await runScan(mint);
      sendJson(res, payload?.scan?.ok === false ? 422 : 200, payload);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: "scan failed", detail: String(err?.message || err) });
    }
    return;
  }

  if (
    url.pathname === "/" ||
    url.pathname.startsWith("/scan/") ||
    url.pathname === "/compare" ||
    url.pathname.startsWith("/compare/")
  ) {
    serveFile(res, path.join(publicDir, "index.html"));
    return;
  }

  const rel = path.normalize(url.pathname).replace(/^\/+/, "");
  serveFile(res, path.join(publicDir, rel));
});

async function boot() {
  try {
    if (process.env.DATABASE_URL) await migratePostgres();
    else await sql("select 1");
  } catch (err) {
    console.error("snapshot store failed to start", err?.message || err);
  }
  server.listen(PORT, "0.0.0.0", () => {
    console.log(`${BRAND.display} listening on http://127.0.0.1:${PORT}`);
  });
}

boot();
