import { cacheWrap } from "./cache.mjs";
import { fetchJson } from "./http.mjs";

function cleanSymbol(symbol) {
  return String(symbol || "")
    .trim()
    .replace(/^\$+/, "")
    .slice(0, 24);
}

export async function checkCopycat(mint, symbol, { liquidityUsd = 0, pairCreatedAt = 0 } = {}) {
  const q = cleanSymbol(symbol);
  if (!q || !mint) return null;
  const url = `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(q)}`;
  const res = await cacheWrap(
    `dexsearch:${q.toUpperCase()}`,
    30 * 60_000,
    () => fetchJson(url, { timeoutMs: 12000 }),
    (v) => v.ok && Array.isArray(v.json?.pairs),
    6 * 3600_000,
  );
  if (!res?.ok || !Array.isArray(res.json?.pairs)) {
    return { ok: false, symbol: q, receipt: url, matches: [] };
  }

  const byMint = new Map();
  for (const pair of res.json.pairs) {
    if (pair?.chainId !== "solana") continue;
    const address = pair?.baseToken?.address;
    const sym = String(pair?.baseToken?.symbol || "");
    if (!address || sym.toUpperCase() !== q.toUpperCase()) continue;
    const liq = Number(pair?.liquidity?.usd) || 0;
    const created = Number(pair?.pairCreatedAt) || 0;
    const prev = byMint.get(address);
    if (!prev || liq > prev.liquidity_usd) {
      byMint.set(address, {
        mint: address,
        symbol: sym,
        name: pair?.baseToken?.name || "",
        liquidity_usd: liq,
        pair_created_at: created,
        pair_url: pair?.url || `https://dexscreener.com/solana/${pair.pairAddress || address}`,
      });
    } else if (created && (!prev.pair_created_at || created < prev.pair_created_at)) {
      prev.pair_created_at = created;
    }
  }

  const matches = [...byMint.values()].sort((a, b) => b.liquidity_usd - a.liquidity_usd);
  if (matches.length <= 1) {
    return { ok: true, symbol: q, duplicate: false, matches, receipt: url };
  }

  const primary = matches[0];
  const oldest = [...matches].sort((a, b) => (a.pair_created_at || Infinity) - (b.pair_created_at || Infinity))[0];
  const self = matches.find((row) => row.mint === mint) || {
    mint,
    symbol: q,
    liquidity_usd: Number(liquidityUsd) || 0,
    pair_created_at: Number(pairCreatedAt) || 0,
  };
  const isOldest = Boolean(oldest?.mint && self.mint === oldest.mint);
  const isLead = self.mint === primary.mint;
  const isPrimary = isOldest || isLead;
  return {
    ok: true,
    symbol: q,
    duplicate: true,
    copycat: !isPrimary,
    primary: isPrimary,
    oldestMint: isOldest,
    liquidityLead: isLead,
    count: matches.length,
    self,
    lead: primary,
    oldest,
    matches: matches.slice(0, 6),
    receipt: url,
  };
}
