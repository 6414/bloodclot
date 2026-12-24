import { cacheGet, cacheSet, coalesce } from "./cache.mjs";
import { fetchJson, sleep } from "./http.mjs";
import { Gate, TokenBucket, jitter } from "./limit.mjs";

const PUBLIC_PRIMARY = "https://api.mainnet-beta.solana.com";
// Full-history public endpoints verified to return getSignaturesForAddress + getTransaction.
// api.mainnet.solana.com is the documented alias of the same public cluster.
const PUBLIC_HISTORY = [PUBLIC_PRIMARY, "https://api.mainnet.solana.com"];
// PublicNode answers account reads, but returns empty signature history for accounts
// that still have transactions on a full-history node. Never use it for history.
const ACCOUNT_FALLBACKS = ["https://solana-rpc.publicnode.com"];

const HISTORY_METHODS = new Set(["getSignaturesForAddress", "getTransaction"]);

// Official public RPC caps a single method at 40 calls / 10s. Stay under that.
const bucket = new TokenBucket({ ratePerSec: 4, burst: 4 });
const gate = new Gate(2);

export function customRpcUrl(raw = process.env.SOLANA_RPC_URL) {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (url.username || url.password) return "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

function fullHistoryEndpoints() {
  const custom = customRpcUrl();
  if (!custom) return PUBLIC_HISTORY;
  return [custom, ...PUBLIC_HISTORY.filter((url) => url !== custom)];
}

function endpointsFor(method) {
  const history = fullHistoryEndpoints();
  if (HISTORY_METHODS.has(method)) return history;
  return [...history, ...ACCOUNT_FALLBACKS];
}

function primaryRpc() {
  return fullHistoryEndpoints()[0] || PUBLIC_PRIMARY;
}

function isRateLimited(res) {
  if (res.status === 429) return true;
  const payload = res.json;
  const rows = Array.isArray(payload) ? payload : [payload];
  return rows.some((row) => {
    const code = row?.error?.code;
    const msg = String(row?.error?.message || "");
    return code === 429 || /too many requests/i.test(msg);
  });
}

function isDisabled(row) {
  const msg = String(row?.error?.message || "");
  return /disabled|blocked|not allowed/i.test(msg);
}

function cacheKey(method, params) {
  return `rpc:${method}:${JSON.stringify(params)}`;
}

async function post(url, body) {
  await bucket.take(Array.isArray(body) ? body.length : 1);
  return gate.run(() =>
    fetchJson(url, {
      timeoutMs: 14000,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      retries: 0,
    }),
  );
}

function methodOf(body) {
  if (Array.isArray(body)) return body[0]?.method || "";
  return body?.method || "";
}

async function postWithRetry(body) {
  let last = null;
  const endpoints = endpointsFor(methodOf(body));
  for (const url of endpoints) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await post(url, body);
      last = { ...res, rpcUrl: url };
      if (res.status === 0 || isRateLimited(res) || res.status >= 500) {
        await sleep(jitter(350 * (attempt + 1) * (attempt + 1)));
        continue;
      }
      return last;
    }
  }
  return last;
}

function okResult(row) {
  return row && row.result !== undefined && !row.error;
}

export function historyResultUsable(method, result) {
  if (method === "getTransaction") return result != null;
  if (method === "getSignaturesForAddress") return Array.isArray(result);
  return result !== undefined;
}

function cacheable(method, result) {
  if (!historyResultUsable(method, result)) return false;
  // An empty signature page is not proof of a blank history. Do not freeze it.
  if (method === "getSignaturesForAddress" && result.length === 0) return false;
  return true;
}

export async function rpcCall(method, params, { cacheTtl = 60_000, staleMs = cacheTtl * 4 } = {}) {
  const key = cacheKey(method, params);
  const cached = cacheGet(key);
  if (cached) return cached;
  return coalesce(key, async () => {
    const again = cacheGet(key);
    if (again) return again;
    const res = await postWithRetry({ jsonrpc: "2.0", id: 1, method, params });
    const row = res?.json;
    if (okResult(row) && historyResultUsable(method, row.result)) {
      const value = { ok: true, result: row.result, rpcUrl: res.rpcUrl, rateLimited: false };
      if (cacheable(method, row.result)) cacheSet(key, value, cacheTtl, staleMs);
      return value;
    }
    return {
      ok: false,
      result: null,
      rpcUrl: res?.rpcUrl || primaryRpc(),
      rateLimited: res ? isRateLimited(res) || isDisabled(row) || res.status === 403 : true,
      error: row?.error || res?.text || "rpc failed",
    };
  });
}

export async function rpcBatch(calls, { cacheTtl = 60_000, staleMs = cacheTtl * 4 } = {}) {
  const out = new Array(calls.length);
  const missing = [];
  calls.forEach((call, index) => {
    const hit = cacheGet(cacheKey(call.method, call.params));
    if (hit) out[index] = hit;
    else missing.push({ ...call, index });
  });
  for (let i = 0; i < missing.length; i += 4) {
    const chunk = missing.slice(i, i + 4);
    const body = chunk.map((call, n) => ({
      jsonrpc: "2.0",
      id: n + 1,
      method: call.method,
      params: call.params,
    }));
    const res = await postWithRetry(body);
    let rows = Array.isArray(res?.json) ? res.json : [];
    if (!rows.length) {
      for (const call of chunk) {
        out[call.index] = await rpcCall(call.method, call.params, {
          cacheTtl: call.cacheTtl || cacheTtl,
          staleMs: call.staleMs || staleMs,
        });
      }
      continue;
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    chunk.forEach((call, n) => {
      const row = byId.get(n + 1);
      if (okResult(row) && historyResultUsable(call.method, row.result)) {
        const value = { ok: true, result: row.result, rpcUrl: res.rpcUrl, rateLimited: false };
        if (cacheable(call.method, row.result)) {
          cacheSet(cacheKey(call.method, call.params), value, call.cacheTtl || cacheTtl, call.staleMs || staleMs);
        }
        out[call.index] = value;
      } else {
        out[call.index] = {
          ok: false,
          result: null,
          rpcUrl: res?.rpcUrl || primaryRpc(),
          rateLimited: res ? isRateLimited(res) || isDisabled(row) : true,
          error: row?.error || res?.text || "rpc failed",
        };
      }
    });
  }
  return out;
}

export function explorerAccount(addr) {
  return `https://solscan.io/account/${addr}`;
}

export function explorerTx(sig) {
  return `https://solscan.io/tx/${sig}`;
}

export function explorerToken(mint) {
  return `https://solscan.io/token/${mint}`;
}

export function rpcHistoryEndpoints() {
  return fullHistoryEndpoints();
}
