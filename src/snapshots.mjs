import { sql } from "./db.mjs";

const KEEP = 30;

function holdersOf(scan) {
  return (scan?.nodes || []).map((node) => ({
    owner: node.owner || "",
    amount: String(node.amount || "0"),
    kind: node.kind || "wallet",
    rank: Number(node.rank) || 0,
    bps: Number(node.bps) || 0,
  }));
}

function sameHolders(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((row, i) => row.owner === b[i].owner && String(row.amount) === String(b[i].amount));
}

export async function latestSnapshot(mint, { beforeId = null } = {}) {
  const rows = beforeId
    ? await sql(
        "select id, mint, taken_at, kind, symbol, supply, holders from holder_snapshots where mint = $1 and id < $2 order by taken_at desc, id desc limit 1",
        [mint, beforeId],
      )
    : await sql(
        "select id, mint, taken_at, kind, symbol, supply, holders from holder_snapshots where mint = $1 order by case when kind = 'baseline' then 0 else 1 end, taken_at desc, id desc limit 1",
        [mint],
      );
  return rows[0] || null;
}

export async function previousScanSnapshot(mint) {
  const rows = await sql(
    "select id, mint, taken_at, kind, symbol, supply, holders from holder_snapshots where mint = $1 and kind = 'scan' order by taken_at desc, id desc limit 1",
    [mint],
  );
  return rows[0] || null;
}

export async function saveSnapshot(mint, scan, { kind = "scan", supply = "0" } = {}) {
  const holders = holdersOf(scan);
  if (!holders.length) return null;
  if (kind === "scan") {
    const prior = await previousScanSnapshot(mint);
    if (prior && sameHolders(prior.holders, holders)) {
      const age = Date.now() - new Date(prior.taken_at).getTime();
      if (age < 15 * 60_000) return prior;
    }
  }
  const rows = await sql(
    "insert into holder_snapshots (mint, kind, symbol, supply, holders) values ($1, $2, $3, $4, $5::jsonb) returning id, mint, taken_at, kind, symbol, supply, holders",
    [mint, kind, scan?.symbol || "", String(supply || "0"), JSON.stringify(holders)],
  );
  await sql(
    `delete from holder_snapshots
     where mint = $1 and kind = 'scan' and id not in (
       select id from holder_snapshots where mint = $1 and kind = 'scan' order by taken_at desc, id desc limit $2
     )`,
    [mint, KEEP],
  );
  return rows[0] || null;
}

export function snapshotView(row) {
  if (!row) return null;
  return {
    id: row.id,
    taken_at: row.taken_at,
    kind: row.kind,
    symbol: row.symbol,
    supply: row.supply,
    holders: row.holders,
  };
}
