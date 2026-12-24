import { BRAND } from "./brand.mjs";
import { cacheGetStale, cacheSet, coalesce } from "./cache.mjs";
import { collectScan } from "./collect.mjs";
import { checkCopycat } from "./copycat.mjs";
import { runDiff, runEngine } from "./engine.mjs";
import { latestSnapshot, saveSnapshot, snapshotView } from "./snapshots.mjs";

const FRESH_MS = 10 * 60_000;
const STALE_MS = 45 * 60_000;

function scanKey(mint) {
  return `scan:v5:${mint}`;
}

function pack(collected, scan, extra = {}) {
  return {
    brand: BRAND,
    collected: {
      image: collected.image,
      dex_ok: collected.dex_ok,
      gecko_ok: collected.gecko_ok,
      holder_source: collected.holder_source,
      rpc_note: collected.rpc_note,
      name: collected.name,
      symbol: collected.symbol,
      mint: collected.mint,
      supply: collected.supply,
      liquidity_usd: collected.liquidity_usd,
      price_usd: collected.price_usd,
      website: collected.website,
      website_status: collected.website_status,
      telemetry: collected.telemetry || [],
    },
    scan,
    ...extra,
  };
}

function withCopycat(collected, copycat) {
  if (!copycat?.ok) return collected;
  return {
    ...collected,
    copycat_duplicate: Boolean(copycat.duplicate),
    copycat_primary: Boolean(copycat.primary),
    copycat_count: Number(copycat.count || copycat.matches?.length || 0),
    copycat_lead_liquidity: Number(copycat.lead?.liquidity_usd || 0),
    copycat_self_liquidity: Number(copycat.self?.liquidity_usd || collected.liquidity_usd || 0),
  };
}

async function scoreBoth(collected) {
  const [scan, scanRaw] = await Promise.all([
    runEngine({ ...collected, exclude_vaults: true }),
    runEngine({ ...collected, exclude_vaults: false }),
  ]);
  return { scan, scanRaw };
}

async function attachHistory(mint, collected, scan) {
  let prior = null;
  let diff = null;
  try {
    prior = snapshotView(await latestSnapshot(mint));
    if (prior?.holders?.length && scan?.nodes?.length) {
      diff = await runDiff({
        supply: collected.supply || prior.supply || "0",
        before: prior.holders,
        after: scan.nodes.map((node) => ({
          owner: node.owner,
          amount: String(node.amount || "0"),
          kind: node.kind || "wallet",
          rank: node.rank || 0,
        })),
      });
    }
    if (scan?.ok) await saveSnapshot(mint, scan, { kind: "scan", supply: collected.supply || "0" });
  } catch (err) {
    diff = { ok: false, error: "snapshot store unavailable", detail: String(err?.message || err) };
  }
  return { prior, diff };
}

async function withHistory(mint, payload) {
  if (!payload?.scan?.ok) return payload;
  try {
    const history = await diffAgainstLatest(mint, payload.scan, payload.collected?.supply);
    return { ...payload, prior: history.prior, diff: history.diff };
  } catch {
    return payload;
  }
}

export async function diffAgainstLatest(mint, scan, supply) {
  const prior = snapshotView(await latestSnapshot(mint));
  if (!prior?.holders?.length || !scan?.nodes?.length) return { prior, diff: null };
  const diff = await runDiff({
    supply: supply || prior.supply || "0",
    before: prior.holders,
    after: scan.nodes.map((node) => ({
      owner: node.owner,
      amount: String(node.amount || "0"),
      kind: node.kind || "wallet",
      rank: node.rank || 0,
    })),
  });
  return { prior, diff };
}

export async function runScan(mint, emit = () => {}) {
  const key = scanKey(mint);
  const cached = cacheGetStale(key);
  if (cached?.fresh) {
    const payload = await withHistory(mint, { ...cached.value, cached: true, partial: false, stage: "done" });
    emit("done", payload);
    return payload;
  }
  if (cached?.value) {
    const payload = await withHistory(mint, { ...cached.value, cached: true, stale: true, partial: false, stage: "done" });
    emit("done", payload);
    coalesce(`refresh:${mint}`, () => buildScan(mint, () => {})).catch(() => {});
    return payload;
  }
  return coalesce(`scan:${mint}`, () => buildScan(mint, emit));
}

async function buildScan(mint, emit) {
  emit("stage", { stage: "metadata", label: "Metadata", telemetry: ["OPENING CASE FILE"] });
  const copycatPromise = { current: null };
  const collected = await collectScan(mint, {
    onStage: async (stage, partial) => {
      if (stage === "metadata") {
        if (partial.symbol) {
          copycatPromise.current = checkCopycat(mint, partial.symbol, {
            liquidityUsd: partial.liquidity_usd,
            pairCreatedAt: partial.pair_created_at,
          }).catch(() => null);
        }
        emit("stage", {
          stage,
          label: "Metadata",
          telemetry: partial.telemetry || [],
          dossier: pack(partial, null, { partial: true, stage }),
        });
        return;
      }
      const scored = stage === "holders" || stage === "graph" || stage === "receipts" ? await scoreBoth(partial) : { scan: null, scanRaw: null };
      emit("stage", {
        stage,
        label: stage === "holders" ? "Holders" : stage === "graph" ? "Cluster graph" : "Receipts",
        telemetry: partial.telemetry || [],
        dossier: pack(partial, scored.scan, { partial: true, stage, scan_raw: scored.scanRaw }),
      });
    },
  });
  const copycat = copycatPromise.current ? await copycatPromise.current : await checkCopycat(mint, collected.symbol, {
    liquidityUsd: collected.liquidity_usd,
    pairCreatedAt: collected.pair_created_at,
  }).catch(() => null);
  const scoredInput = withCopycat(collected, copycat);
  const { scan, scanRaw } = await scoreBoth(scoredInput);
  const history = scan?.ok ? await attachHistory(mint, scoredInput, scan) : { prior: null, diff: null };
  const payload = pack(collected, scan, {
    partial: false,
    stage: "done",
    cached: false,
    scan_raw: scanRaw,
    copycat,
    prior: history.prior,
    diff: history.diff,
    telemetry: collected.telemetry || [],
  });
  if (scan?.ok !== false && collected.holder_source && collected.holder_source !== "unavailable") {
    cacheSet(scanKey(mint), payload, FRESH_MS, STALE_MS);
  }
  emit("done", payload);
  return payload;
}

export function cachedScan(mint) {
  return cacheGetStale(scanKey(mint))?.value || null;
}
