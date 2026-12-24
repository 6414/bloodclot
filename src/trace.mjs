import { cacheGet, cacheSet } from "./cache.mjs";
import { lookupKnown } from "./known.mjs";
import { explorerAccount, explorerTx, rpcBatch, rpcCall } from "./rpc.mjs";

const SIG_LIMIT = 1000;
const MAX_SIG_PAGES = 3;
const RECENT_TXS = 2;
const LAUNCH_WINDOW_SEC = 30 * 60;
const LAUNCH_SLOT_SPAN = 3000;
const SAME_SLOT_DELTA = 2;

export function accountKeys(tx) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  return keys.map((k) => (typeof k === "string" ? k : k?.pubkey || "")).filter(Boolean);
}

export function feePayerOf(tx) {
  return accountKeys(tx)[0] || "";
}

function allInstructions(tx) {
  const ixs = [...(tx?.transaction?.message?.instructions || [])];
  for (const inner of tx?.meta?.innerInstructions || []) {
    ixs.push(...(inner.instructions || []));
  }
  return ixs;
}

export function extractFunder(tx, owner) {
  if (!tx || !owner) return "";
  for (const ix of allInstructions(tx)) {
    const parsed = ix?.parsed;
    if (parsed?.type === "transfer" && parsed?.info?.destination === owner && parsed?.info?.source) {
      return parsed.info.source;
    }
  }
  const keys = accountKeys(tx);
  const pre = tx?.meta?.preBalances || [];
  const post = tx?.meta?.postBalances || [];
  const idx = keys.indexOf(owner);
  if (idx < 0) return "";
  if ((post[idx] || 0) <= (pre[idx] || 0)) return "";
  let best = "";
  let drop = 0;
  for (let i = 0; i < keys.length; i++) {
    if (i === idx) continue;
    const delta = (pre[i] || 0) - (post[i] || 0);
    if (delta > drop) {
      drop = delta;
      best = keys[i];
    }
  }
  return best;
}

function tokenAmount(row) {
  const raw = row?.uiTokenAmount?.amount ?? row?.amount ?? "0";
  try {
    return BigInt(String(raw));
  } catch {
    return 0n;
  }
}

export function mintTransfers(tx, mint) {
  const out = [];
  for (const ix of allInstructions(tx)) {
    const parsed = ix?.parsed;
    if (!parsed || (parsed.type !== "transfer" && parsed.type !== "transferChecked")) continue;
    const info = parsed.info || {};
    if (parsed.type === "transferChecked" && info.mint && info.mint !== mint) continue;
    if (!info.source || !info.destination) continue;
    out.push({
      source: info.source,
      destination: info.destination,
      authority: info.authority || info.multisigAuthority || "",
    });
  }

  const pre = new Map();
  const post = new Map();
  for (const row of tx?.meta?.preTokenBalances || []) {
    if (row?.mint !== mint || !row.owner) continue;
    pre.set(row.owner, (pre.get(row.owner) || 0n) + tokenAmount(row));
  }
  for (const row of tx?.meta?.postTokenBalances || []) {
    if (row?.mint !== mint || !row.owner) continue;
    post.set(row.owner, (post.get(row.owner) || 0n) + tokenAmount(row));
  }
  const owners = new Set([...pre.keys(), ...post.keys()]);
  const gained = [];
  const lost = [];
  for (const owner of owners) {
    const delta = (post.get(owner) || 0n) - (pre.get(owner) || 0n);
    if (delta > 0n) gained.push(owner);
    if (delta < 0n) lost.push(owner);
  }
  if (gained.length && lost.length) {
    for (const source of lost) {
      for (const destination of gained) {
        if (source !== destination) out.push({ source, destination, authority: source, ownerLevel: true });
      }
    }
  }
  return out;
}

function edgeKey(a, b, kind) {
  return a < b ? `${a}|${b}|${kind}` : `${b}|${a}|${kind}`;
}

function pushEdge(edges, seen, a, b, kind, receipt) {
  if (!a || !b || a === b) return;
  const key = edgeKey(a, b, kind);
  if (seen.has(key)) return;
  seen.add(key);
  edges.push({ a, b, kind, receipt: receipt || "" });
}

function feePayerLinkable(fee, holderOwners) {
  if (!fee) return false;
  if (holderOwners.has(fee)) return true;
  const known = lookupKnown(fee);
  if (known?.skipTrace) return false;
  return true;
}

function inLaunchWindow(trace, pairCreatedUnix, anchor) {
  if (!trace?.slot) return false;
  if (pairCreatedUnix > 0 && trace.time > 0) {
    return trace.time >= pairCreatedUnix - 180 && trace.time <= pairCreatedUnix + LAUNCH_WINDOW_SEC;
  }
  if (anchor?.time > 0 && trace.time > 0) return trace.time <= anchor.time + 20 * 60;
  if (anchor?.slot > 0) return trace.slot <= anchor.slot + LAUNCH_SLOT_SPAN;
  return false;
}

export function buildLinkageEdges(traces, { mint, pairCreatedUnix = 0 } = {}) {
  const edges = [];
  const seen = new Set();
  const byOwner = new Map();
  const byAccount = new Map();
  const holderOwners = new Set();
  for (const trace of traces) {
    if (!trace?.owner) continue;
    holderOwners.add(trace.owner);
    byOwner.set(trace.owner, trace);
    if (trace.token_account) byAccount.set(trace.token_account, trace);
  }

  const resolveOwner = (addr) => {
    if (!addr) return "";
    if (byOwner.has(addr)) return addr;
    return byAccount.get(addr)?.owner || "";
  };

  for (const trace of traces) {
    for (const xfer of trace.transfers || []) {
      const from = resolveOwner(xfer.source) || resolveOwner(xfer.authority);
      const to = resolveOwner(xfer.destination);
      if (from && to && from !== to && holderOwners.has(from) && holderOwners.has(to)) {
        pushEdge(edges, seen, from, to, "transfer", trace.receipt || xfer.receipt || "");
      }
    }
  }

  const byFee = new Map();
  for (const trace of traces) {
    if (!trace?.traced || !trace.fee_payer) continue;
    if (!feePayerLinkable(trace.fee_payer, holderOwners)) continue;
    if (!byFee.has(trace.fee_payer)) byFee.set(trace.fee_payer, []);
    byFee.get(trace.fee_payer).push(trace);
  }
  for (const group of byFee.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        pushEdge(edges, seen, group[i].owner, group[j].owner, "shared_fee_payer", group[i].receipt || group[j].receipt);
      }
    }
  }

  const acquired = traces.filter((t) => t?.traced && t.slot > 0);
  const anchor = acquired.slice().sort((a, b) => a.slot - b.slot)[0] || null;
  const launch = acquired.filter((t) => inLaunchWindow(t, pairCreatedUnix, anchor));
  for (let i = 0; i < launch.length; i++) {
    for (let j = i + 1; j < launch.length; j++) {
      const delta = Math.abs(launch[i].slot - launch[j].slot);
      if (delta <= SAME_SLOT_DELTA) {
        pushEdge(edges, seen, launch[i].owner, launch[j].owner, "same_slot", launch[i].receipt || launch[j].receipt);
      }
    }
  }

  return edges;
}

export function traceCoverage(traced, requested) {
  if (!requested) return { complete: false, ratio: 0 };
  return { complete: traced * 2 >= requested, ratio: traced / requested };
}

async function loadSignatures(address) {
  const rows = [];
  let before = "";
  for (let page = 0; page < MAX_SIG_PAGES; page++) {
    const opts = before ? { limit: SIG_LIMIT, before } : { limit: SIG_LIMIT };
    const res = await rpcCall("getSignaturesForAddress", [address, opts], {
      cacheTtl: 10 * 60_000,
      staleMs: 60 * 60_000,
    });
    if (!res?.ok || !Array.isArray(res.result)) {
      return { ok: false, rateLimited: Boolean(res?.rateLimited), rows, complete: false };
    }
    if (!res.result.length) {
      return { ok: true, empty: page === 0, rateLimited: false, rows, complete: page > 0 };
    }
    rows.push(...res.result);
    if (res.result.length < SIG_LIMIT) {
      return { ok: true, empty: false, rateLimited: false, rows, complete: true };
    }
    before = res.result[res.result.length - 1]?.signature || "";
    if (!before) return { ok: true, empty: false, rateLimited: false, rows, complete: false };
  }
  return { ok: true, empty: false, rateLimited: false, rows, complete: false };
}

function txParams(signature, version) {
  return [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: version }];
}

async function loadTransactions(signatures) {
  const unique = [...new Set(signatures.filter(Boolean))];
  const found = new Map();
  if (!unique.length) return found;
  const calls = unique.map((signature) => ({
    method: "getTransaction",
    params: txParams(signature, 1),
    cacheTtl: 30 * 60_000,
    staleMs: 6 * 3600_000,
  }));
  const results = await rpcBatch(calls);
  const retry = [];
  unique.forEach((signature, i) => {
    const row = results[i];
    if (row?.ok && row.result) {
      found.set(signature, row);
      return;
    }
    const msg = String(row?.error?.message || row?.error || "");
    const needed = msg.match(/maxSupportedTransactionVersion":\s*(\d+)/i) || msg.match(/version \((\d+)\)/i);
    if (needed) retry.push({ signature, version: Number(needed[1]) || 1 });
    else found.set(signature, row || { ok: false, rateLimited: true, result: null });
  });
  for (const item of retry) {
    const row = await rpcCall("getTransaction", txParams(item.signature, item.version), {
      cacheTtl: 30 * 60_000,
      staleMs: 6 * 3600_000,
    });
    found.set(item.signature, row);
  }
  return found;
}

function oldestSuccess(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]?.signature && !rows[i].err) return rows[i];
  }
  return null;
}

function newestSuccess(rows, skipSig, limit) {
  const out = [];
  for (const row of rows) {
    if (!row?.signature || row.err || row.signature === skipSig) continue;
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

export async function traceTopHolders(holders, mint, { pairCreatedUnix = 0, budget = 10 } = {}) {
  const targets = [];
  for (const holder of holders) {
    if (holder.kind !== "wallet" || holder.skipTrace || !holder.owner || !holder.token_account) continue;
    if (targets.length >= budget) break;
    targets.push(holder);
  }

  const traces = [];
  const needTx = [];
  for (const holder of targets) {
    const cacheKey = `ata-trace:v2:${mint}:${holder.token_account}`;
    const cached = cacheGet(cacheKey);
    if (cached?.traced) {
      traces.push({ ...cached, owner: holder.owner, token_account: holder.token_account });
      continue;
    }
    const sigs = await loadSignatures(holder.token_account);
    if (!sigs.ok) {
      traces.push({
        owner: holder.owner,
        token_account: holder.token_account,
        traced: false,
        rateLimited: true,
        historyComplete: false,
      });
      continue;
    }
    if (sigs.empty || !sigs.rows.length) {
      traces.push({
        owner: holder.owner,
        token_account: holder.token_account,
        traced: false,
        rateLimited: false,
        historyComplete: false,
        emptyHistory: true,
      });
      continue;
    }
    const oldest = sigs.complete ? oldestSuccess(sigs.rows) : null;
    const recent = newestSuccess(sigs.rows, oldest?.signature, RECENT_TXS);
    const signatures = [...(oldest ? [oldest.signature] : []), ...recent.map((r) => r.signature)];
    needTx.push({ holder, sigs, oldest, signatures, cacheKey });
    traces.push({
      owner: holder.owner,
      token_account: holder.token_account,
      pending: true,
      historyComplete: sigs.complete,
    });
  }

  const txMap = await loadTransactions(needTx.flatMap((row) => row.signatures));
  const pendingByOwner = new Map(needTx.map((row) => [row.holder.owner, row]));

  const finished = traces.map((trace) => {
    if (!trace.pending) return trace;
    const job = pendingByOwner.get(trace.owner);
    const oldestTx = job.oldest ? txMap.get(job.oldest.signature) : null;
    const acquired = Boolean(job.sigs.complete && oldestTx?.ok && oldestTx.result);
    const transfers = [];
    let rateLimited = false;
    for (const signature of job.signatures) {
      const row = txMap.get(signature);
      if (!row?.ok || !row.result) {
        if (row?.rateLimited) rateLimited = true;
        continue;
      }
      for (const xfer of mintTransfers(row.result, mint)) {
        transfers.push({ ...xfer, receipt: explorerTx(signature) });
      }
    }
    const tx = acquired ? oldestTx.result : null;
    const fee = tx ? feePayerOf(tx) : "";
    const funder = tx ? extractFunder(tx, job.holder.owner) : "";
    const value = {
      owner: job.holder.owner,
      token_account: job.holder.token_account,
      traced: acquired,
      rateLimited: rateLimited && !acquired,
      historyComplete: job.sigs.complete,
      fee_payer: fee,
      slot: tx?.slot || 0,
      time: tx?.blockTime || 0,
      signature: job.oldest?.signature || "",
      receipt: job.oldest?.signature ? explorerTx(job.oldest.signature) : explorerAccount(job.holder.token_account),
      funder: funder && funder !== job.holder.owner ? funder : "",
      funder_receipt: funder && funder !== job.holder.owner ? explorerTx(job.oldest.signature) : "",
      transfers,
    };
    if (value.traced) cacheSet(job.cacheKey, value, 7 * 24 * 3600_000, 30 * 24 * 3600_000);
    return value;
  });

  const edges = buildLinkageEdges(finished, { mint, pairCreatedUnix });
  const traced = finished.filter((t) => t.traced).length;
  const rateLimited = finished.filter((t) => t.rateLimited).length;
  const coverage = traceCoverage(traced, targets.length);
  return {
    traces: finished,
    edges,
    requested: targets.length,
    traced,
    rateLimited,
    complete: coverage.complete,
  };
}
